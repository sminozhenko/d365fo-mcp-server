/**
 * d365fo_file modify add-field / add-relation on a table, through the whole tool: the new field
 * joins AutoReport, the new relation gets its OnDelete, and a failed atomic batch takes both back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { d365foFileTool } from '../../src/tools/d365foFile';

const { bridgeAddField, bridgeAddRelation } = vi.hoisted(() => ({
  bridgeAddField: vi.fn(),
  bridgeAddRelation: vi.fn(),
}));

// ─── In-memory filesystem ────────────────────────────────────────────────────
// The reconcile step re-reads what the writer actually produced, so the mock has
// to behave like a disk, not like a stub that always answers the same string.

const { files } = vi.hoisted(() => ({ files: new Map<string, string>() }));

vi.mock('fs/promises', () => ({
  readFile: vi.fn(async (p: string) => {
    if (files.has(p)) return files.get(p)!;
    if (p.endsWith('.rnrproj')) return `<Project><ItemGroup /></Project>`;
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  }),
  writeFile: vi.fn(async (p: string, content: string) => {
    files.set(p, content);
  }),
  copyFile: vi.fn(async () => {}),
  mkdir: vi.fn(async () => {}),
  access: vi.fn(async (p: string) => {
    if (/^[A-Za-z]:[\\/]?$/.test(p) || p === '/' || files.has(p)) return;
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  }),
  stat: vi.fn(async () => ({ isFile: () => true, isDirectory: () => false, size: 1024 })),
  readdir: vi.fn(async () => []),
  // The direct-XML writes go through writeFileAtomic: a temp sibling written with
  // writeFile, then renamed over the target (rm cleans the temp up on failure).
  // The rename has to MOVE the entry, not merely succeed: a no-op leaves the
  // content parked under the temp path, so the target reads back as whatever it
  // held before the write and the assertions below silently test nothing.
  rename: vi.fn(async (from: string, to: string) => {
    const content = files.get(from);
    if (content === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    files.set(to, content);
    files.delete(from);
  }),
  rm: vi.fn(async (p: string) => {
    files.delete(p);
  }),
}));

vi.mock('../../src/bridge/bridgeAdapter', async orig => {
  const actual = await orig<typeof import('../../src/bridge/bridgeAdapter')>();
  return {
    ...actual,
    bridgeAddField,
    bridgeAddRelation,
    bridgeRefreshProvider: vi.fn(async () => ({ success: true, elapsedMs: 1 })),
    bridgeValidateAfterWrite: vi.fn(async () => null),
  };
});

vi.mock('../../src/utils/configManager', () => ({
  getConfigManager: vi.fn(() => ({
    ensureLoaded: vi.fn(async () => {}),
    getPackagePath: vi.fn(() => 'K:\\PackagesLocalDirectory'),
    getModelName: vi.fn(() => 'ContosoExt'),
    // Writes are measured against the anchor, not the active model (see getWriteAnchorModel).
    getWriteAnchorModel: vi.fn(() => 'ContosoExt'),
    getToolProjectSwitch: vi.fn(() => null),
    getPackageNameFromWorkspacePath: vi.fn(() => 'ContosoExt'),
    getProjectPath: vi.fn(async () => null),
    getSolutionPath: vi.fn(async () => null),
    getDevEnvironmentType: vi.fn(async () => 'traditional'),
    getCustomPackagesPath: vi.fn(async () => null),
    getMicrosoftPackagesPath: vi.fn(async () => null),
  })),
  fallbackPackagePath: vi.fn(() => 'C:\\AosService\\PackagesLocalDirectory'),
  extractModelFromFilePath: vi.fn(() => null),
}));

vi.mock('../../src/utils/packageResolver', () => ({
  PackageResolver: vi.fn(function () {
    return {
      resolve: vi.fn(async (modelName: string) => ({
        packageName: modelName,
        modelName,
        rootPath: 'K:\\PackagesLocalDirectory',
      })),
      resolveWithPackage: vi.fn((m: string, p: string) => ({
        packageName: p,
        modelName: m,
        rootPath: 'K:\\PackagesLocalDirectory',
      })),
    };
  }),
}));

vi.mock('../../src/utils/modelClassifier', () => ({
  registerCustomModel: vi.fn(),
  isAsGivenNamingMode: vi.fn(() => false),
  resolveObjectPrefix: vi.fn(() => ''),
  applyObjectPrefix: vi.fn((name: string) => name),
  getObjectSuffix: vi.fn(() => ''),
  applyObjectSuffix: vi.fn((name: string) => name),
  getExtensionNamingStyle: vi.fn(() => 'prefix'),
  // Unset EXTENSION_CLASS_NAMING_STYLE inherits the style above; these tests never switch it.
  getExtensionClassNamingStyle: vi.fn(() => 'prefix'),
  isCustomModel: vi.fn(() => true),
  isStandardModel: vi.fn(() => false),
}));

const FILE = 'K:\\PackagesLocalDirectory\\ContosoExt\\ContosoExt\\AxTable\\ContosoRentTable.xml';
const field = (name: string) =>
  `\t\t<AxTableField xmlns=""\n\t\t\ti:type="AxTableFieldContainer">\n\t\t\t<Name>${name}</Name>\n\t\t</AxTableField>\n`;
const TABLE =
  '<?xml version="1.0" encoding="utf-8"?>\n<AxTable xmlns:i="http://www.w3.org/2001/XMLSchema-instance">\n' +
  '\t<Name>ContosoRentTable</Name>\n\t<FieldGroups>\n\t\t<AxTableFieldGroup>\n\t\t\t<Name>AutoReport</Name>\n\t\t\t<Fields />\n' +
  `\t\t</AxTableFieldGroup>\n\t</FieldGroups>\n\t<Fields>\n${field('RentId')}\t</Fields>\n\t<Relations />\n</AxTable>\n`;

const addField = { operation: 'add-field', fieldName: 'Note', fieldBaseType: 'Container' };
const addRelation = {
  operation: 'add-relation',
  relationName: 'CustTable',
  relatedTable: 'CustTable',
  relationConstraints: [{ fieldName: 'RentId', relatedFieldName: 'AccountNum' }],
};

async function modify(args: Record<string, unknown>) {
  const r: any = await d365foFileTool(
    {
      method: 'tools/call',
      params: {
        name: 'd365fo_file',
        arguments: { action: 'modify', objectType: 'table', objectName: 'ContosoRentTable', filePath: FILE, ...args },
      },
    } as any,
    { bridge: { isReady: true, metadataAvailable: true }, symbolIndex: undefined } as any,
  );
  return {
    text: r.content[0].text as string,
    isError: !!r.isError,
    xml: files
      .get(FILE)!
      .replace(/^\uFEFF/, '')
      .replace(/\r\n/g, '\n'),
  };
}

beforeEach(() => {
  files.clear();
  files.set(FILE, TABLE);
  // The bridge writes the field into the table and nothing else.
  bridgeAddField.mockReset().mockImplementation(async (_b: unknown, _t: string, name: string) => {
    files.set(
      FILE,
      files.get(FILE)!.replace(/\t<\/Fields>(\r?\n)\t<Relations/, `${field(name)}\t</Fields>$1\t<Relations`),
    );
    return { success: true, message: `Field ${name} added` };
  });
  // A table that is not compiled yet: the tool then writes the relation itself.
  bridgeAddRelation
    .mockReset()
    .mockResolvedValue({ success: false, message: "table or table-extension 'ContosoRentTable' not found" });
});

describe('modify on a table', () => {
  it('add-field puts the field in AutoReport and drops the advice to group it', async () => {
    const r = await modify(addField);
    expect(r.isError, r.text).toBe(false);
    expect(r.xml).toContain('<DataField>Note</DataField>');
    expect(r.text).toContain('AutoReport: Note');
    expect(r.text).not.toContain('BPErrorTableFieldNotInFieldGroup');
  });

  it.each([
    [undefined, 'Restricted'],
    ['None', 'None'],
  ])('add-relation with relationOnDelete %s writes %s', async (relationOnDelete, expected) => {
    const r = await modify({ ...addRelation, ...(relationOnDelete ? { relationOnDelete } : {}) });
    expect(r.isError, r.text).toBe(false);
    expect(r.xml).toContain(`<OnDelete>${expected}</OnDelete>`);
    expect(r.xml).not.toContain('<DataField>');
  });

  it('a failed atomic batch takes the additions back', async () => {
    const r = await modify({ atomic: true, operations: [addField, addRelation, { operation: 'add-field' }] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('2 rolled back');
    expect(files.get(FILE)).toBe(TABLE);
  });

  it.each([
    ['add-field-to-field-group', { fieldName: 'Note', fieldGroupName: 'Overview' }],
    ['add-field-group', { fieldGroupName: 'Overview', fieldGroupFields: ['Note'] }],
  ])('leaves the field to a later %s of the batch', async (operation, params) => {
    const r = await modify({ operations: [addField, { operation, ...params }] });
    expect(r.xml).toContain('<Name>Note</Name>');
    expect(/<Name>AutoReport<[\s\S]*?<\/AxTableFieldGroup>/.exec(r.xml)![0]).not.toContain('Note');
  });
});

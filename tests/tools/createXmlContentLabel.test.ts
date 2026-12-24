/**
 * d365fo_file create with xmlContent: no label is created that the file does not use.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleCreateD365File } from '../../src/tools/write/createD365File';
import { resolveOrCreateLabelRef } from '../../src/tools/write/createLabel';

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
  return { ...actual, bridgeValidateAfterWrite: vi.fn(async () => null) };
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

vi.mock('../../src/tools/write/createLabel', async orig => ({
  ...(await orig<typeof import('../../src/tools/write/createLabel')>()),
  resolveOrCreateLabelRef: vi.fn(async () => ({ ref: '@ContosoExt:Derived', note: 'label created' })),
}));

const TABLE = `<?xml version="1.0" encoding="utf-8"?>
<AxTable xmlns:i="http://www.w3.org/2001/XMLSchema-instance">
	<Name>ContosoRentStaging</Name>
	<SourceCode>
		<Declaration><![CDATA[
public class ContosoRentStaging extends common
{
}
]]></Declaration>
		<Methods />
	</SourceCode>
	<Label>@ContosoExt:RentStaging</Label>
	<PrimaryIndex>StagingIdx</PrimaryIndex>
	<TableGroup>Staging</TableGroup>
	<DeleteActions />
	<FieldGroups>
		<AxTableFieldGroup>
			<Name>AutoReport</Name>
			<Fields />
		</AxTableFieldGroup>
	</FieldGroups>
	<Fields>
		<AxTableField xmlns=""
			i:type="AxTableFieldString">
			<Name>RentId</Name>
		</AxTableField>
	</Fields>
	<FullTextIndexes />
	<Indexes>
		<AxTableIndex>
			<Name>StagingIdx</Name>
			<AlternateKey>Yes</AlternateKey>
			<Fields>
				<AxTableIndexField>
					<DataField>RentId</DataField>
				</AxTableIndexField>
			</Fields>
		</AxTableIndex>
	</Indexes>
	<Mappings />
	<Relations>
		<AxTableRelation>
			<Name>CustTable</Name>
			<RelatedTable>CustTable</RelatedTable>
			<Constraints />
		</AxTableRelation>
	</Relations>
	<StateMachines />
</AxTable>
`;

const lf = (s: string) =>
  s
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .trimEnd();
const FOLDER = { table: 'AxTable', enum: 'AxEnum' } as const;

async function write(
  objectType: keyof typeof FOLDER,
  objectName: string,
  extra: Record<string, unknown>,
  onDisk?: string,
) {
  const target = `K:\\PackagesLocalDirectory\\ContosoExt\\ContosoExt\\${FOLDER[objectType]}\\${objectName}.xml`;
  if (onDisk) files.set(target, onDisk);
  const r: any = await handleCreateD365File({
    method: 'tools/call',
    params: {
      name: 'd365fo_file',
      arguments: {
        objectType,
        objectName,
        modelName: 'ContosoExt',
        packageName: 'ContosoExt',
        packagePath: 'K:\\PackagesLocalDirectory',
        addToProject: false,
        ...extra,
      },
    },
  } as any);
  const xml = [...files].find(([p]) => p.endsWith(`${objectName}.xml`))?.[1] ?? '';
  return { text: r.content[0].text as string, isError: r.isError, xml: lf(xml) };
}

beforeEach(() => {
  files.clear();
  vi.mocked(resolveOrCreateLabelRef).mockClear();
});

describe('a label derived from the name', () => {
  it.each([
    ['new', undefined],
    ['existing', TABLE],
  ])('is not made for xmlContent, %s table', async (_n, old) => {
    const r = await write('table', 'ContosoRentStaging', { xmlContent: TABLE, overwrite: !!old }, old);
    expect(resolveOrCreateLabelRef).not.toHaveBeenCalled();
    expect(r.xml).toContain('<Label>@ContosoExt:RentStaging</Label>');
  });

  it('is not made for an enum from xmlContent', async () => {
    const xml =
      '<?xml version="1.0" encoding="utf-8"?>\n<AxEnum xmlns:i="http://www.w3.org/2001/XMLSchema-instance">\n' +
      '\t<Name>ContosoRentStatus</Name>\n\t<EnumValues />\n</AxEnum>\n';
    const r = await write('enum', 'ContosoRentStatus', { xmlContent: xml });
    expect(r.isError, r.text).toBeFalsy();
    expect(resolveOrCreateLabelRef).not.toHaveBeenCalled();
  });

  it('is not made from properties.label when the XML has a label', async () => {
    const r = await write('table', 'ContosoRentStaging', { xmlContent: TABLE, properties: { label: 'Rent' } });
    expect(resolveOrCreateLabelRef).not.toHaveBeenCalled();
    expect(r.text).not.toContain('BPErrorLabelIsText');
    expect(r.text).toContain('Ignored properties: label');
  });

  it('is made from properties.label, and used, when the XML has none', async () => {
    const xmlContent = TABLE.replace(/\t<Label>.*\n/, '');
    const r = await write('table', 'ContosoRentStaging', { xmlContent, properties: { label: 'Rent' } });
    expect(resolveOrCreateLabelRef).toHaveBeenCalledOnce();
    expect(r.xml).toContain('<Label>@ContosoExt:Derived</Label>');
  });

  it('is still made for a table created from properties', async () => {
    const r = await write('table', 'ContosoRentStaging', {
      properties: { fields: [{ name: 'RentId', type: 'String' }] },
    });
    expect(r.isError, r.text).toBeFalsy();
    expect(resolveOrCreateLabelRef).toHaveBeenCalled();
  });
});

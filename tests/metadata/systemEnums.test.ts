/**
 * Enums the platform defines in its DLLs (SelectionField, FormViewOption, …) have no AxEnum file.
 * validate_code reported them as errors; the index now takes them from the DLLs.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENUM_DLL_NEW, ENUM_DLL_OLD } from '../fixtures/enumLibrary';
import { readPublicEnums } from '../../src/metadata/dotnetEnumReader';
import { XppSymbolIndex } from '../../src/metadata/symbolIndex';
import {
  extractSystemEnums,
  findSystemEnum,
  loadExtractedSystemEnums,
  refreshSystemEnums,
} from '../../src/metadata/systemEnums';
import { resolveXppReferences } from '../../src/tools/write/resolveReferences';
import { getEnumInfoTool } from '../../src/tools/readers/enumInfo';
import { scheduleStartupReindex } from '../../src/tools/sdlc/modelReindex';

const roots = vi.hoisted(() => ({ packages: '' }));
vi.mock('../../src/utils/configManager', async orig => ({
  ...(await orig<typeof import('../../src/utils/configManager')>()),
  getConfigManager: () => ({
    getContext: () => null,
    ensureLoaded: async () => undefined,
    getCustomPackagesPath: async () => null,
    getDevEnvironmentType: async () => 'traditional',
    getMicrosoftPackagesPath: async () => null,
    getPackagePath: () => roots.packages,
    getModelName: () => null,
    getAutoDetectedModelName: async () => null,
  }),
}));

let root: string;
let index: XppSymbolIndex;

/** The platform's bin folder. The second DLL holds nothing new. */
function install(dll: Buffer): void {
  const bin = path.join(roots.packages, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'Microsoft.Dynamics.AX.Xpp.Support.dll'), dll);
  fs.writeFileSync(path.join(bin, 'Microsoft.Dynamics.AX.Data.Core.dll'), ENUM_DLL_OLD);
}

/** The same file content with another date, as a platform update leaves it. */
function touch(): void {
  const at = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(roots.packages, 'bin', 'Microsoft.Dynamics.AX.Xpp.Support.dll'), at, at);
}

const stored = () => index.db.prepare('SELECT name, value_names FROM system_enums ORDER BY name').all();
const symbol = (name: string, type: string, parentName?: string) =>
  index.addSymbol({ name, type, parentName, filePath: '/x.xml', model: 'ContosoExt' } as any);
const check = (code: string) =>
  resolveXppReferences(code, { db: index.db, getLabelById: () => [], getLabelFileIds: () => [] } as any).violations;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'system-enums-'));
  roots.packages = path.join(root, 'PackagesLocalDirectory');
  index = new XppSymbolIndex(':memory:', ':memory:');
});

afterEach(() => {
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('reading enums from a .NET assembly', () => {
  it('finds the public enums and their values, and nothing else', () => {
    const found = readPublicEnums(ENUM_DLL_OLD).map(e => `${e.namespace}.${e.name}: ${e.values.join(',')}`);
    expect(found.sort()).toEqual([
      'Contoso.Other.ContosoElsewhere: One',
      'Dynamics.AX.Application.ContosoViewOption: Auto,Details,Grid',
      'Dynamics.AX.Application.boolean: __false,__true',
      'Microsoft.Dynamics.Ax.Xpp.ContosoSelection: Sum,Max',
      'Microsoft.Dynamics.Ax.Xpp.ContosoViewOption: Auto,Extra',
    ]);
  });

  it('refuses bytes that are no assembly', () => {
    expect(() => readPublicEnums(Buffer.alloc(512))).toThrow();
    expect(() => readPublicEnums(ENUM_DLL_OLD.subarray(0, 700))).toThrow();
  });
});

describe('system enums in the index', () => {
  it('keeps the enums X++ sees without a using, with the values of both namespaces', () => {
    install(ENUM_DLL_OLD);
    expect(refreshSystemEnums(index.db, [roots.packages])).toBe(2);
    expect(findSystemEnum(index.db, 'contosoviewoption')).toEqual({
      installed: true,
      name: 'ContosoViewOption',
      values: ['Auto', 'Details', 'Grid', 'Extra'],
    });
    expect(findSystemEnum(index.db, 'boolean')).toBeNull();
    expect(findSystemEnum(index.db, 'ContosoElsewhere')).toBeNull();
  });

  it('reads the DLLs once, and again after a platform update', () => {
    install(ENUM_DLL_OLD);
    refreshSystemEnums(index.db, [roots.packages]);
    expect(refreshSystemEnums(index.db, [roots.packages])).toBeNull();
    install(ENUM_DLL_NEW);
    touch();
    expect(refreshSystemEnums(index.db, [roots.packages])).toBe(2);
    expect(findSystemEnum(index.db, 'ContosoViewOption')?.values).toContain('Beta');
  });

  it('stores the same through a full build as through a refresh', () => {
    install(ENUM_DLL_NEW);
    const metadata = path.join(root, 'extracted');
    expect(extractSystemEnums([path.join(root, 'none'), roots.packages], metadata)).toBe(2);
    expect(loadExtractedSystemEnums(index.db, metadata)).toBe(2);
    const built = stored();
    expect(refreshSystemEnums(index.db, [roots.packages])).toBeNull(); // the build recorded these DLLs
    index.db.exec('DELETE FROM system_enums; DELETE FROM _index_meta');
    refreshSystemEnums(index.db, [roots.packages]);
    expect(stored()).toEqual(built);
  });

  it('goes through the real extract and build scripts', async () => {
    install(ENUM_DLL_OLD);
    const model = path.join(roots.packages, 'ApplicationPlatform', 'ApplicationPlatform', 'AxEnum');
    fs.mkdirSync(model, { recursive: true });
    fs.writeFileSync(path.join(model, 'ContosoStatus.xml'), '<AxEnum><Name>ContosoStatus</Name></AxEnum>');
    const db = path.join(root, 's.db');
    const run = (script: string) =>
      promisify(execFile)(process.execPath, ['--import', 'tsx/esm', path.join('scripts', script)], {
        env: {
          ...process.env,
          D365FO_PACKAGE_PATH: roots.packages,
          METADATA_PATH: path.join(root, 'extracted'),
          EXTRACT_MODE: 'standard',
          DB_PATH: db,
          LABELS_DB_PATH: path.join(root, 'l.db'),
          INCLUDE_LABELS: 'false',
          DEV_ENVIRONMENT_TYPE: 'traditional',
          CUSTOM_MODELS: '',
        },
      });
    await run('extract-metadata.ts');
    await run('extract-metadata.ts'); // the orphan sweep of a second run must not remove the file
    await run('build-database.ts');
    const built = new XppSymbolIndex(db, path.join(root, 'l.db'));
    try {
      expect(findSystemEnum(built.db, 'ContosoSelection')?.values).toEqual(['Sum', 'Max']);
      expect(refreshSystemEnums(built.db, [roots.packages])).toBeNull();
    } finally {
      built.close();
    }
  }, 60_000);

  it('keeps what is stored when the DLLs are missing or unreadable', () => {
    install(ENUM_DLL_OLD);
    refreshSystemEnums(index.db, [roots.packages]);
    const before = stored();
    expect(refreshSystemEnums(index.db, [path.join(root, 'none')])).toBeNull();
    install(Buffer.from('not a library'));
    expect(() => refreshSystemEnums(index.db, [roots.packages])).toThrow();
    expect(stored()).toEqual(before);
  });

  it('is filled by the start-up pass, which an older index needs', async () => {
    install(ENUM_DLL_OLD);
    const lines: string[] = [];
    scheduleStartupReindex({ symbolIndex: index } as any, line => lines.push(line), 0);
    await vi.waitFor(() => expect(lines).toContain('Read 2 system enums from the platform DLLs'));
    expect(stored()).toHaveLength(2);
  });
});

describe('validate_code on system enums', () => {
  beforeEach(() => {
    install(ENUM_DLL_OLD);
    refreshSystemEnums(index.db, [roots.packages]);
  });

  it('accepts a value, also when a table field has the name of the enum', () => {
    expect(check('ContosoViewOption::Details;')).toEqual([]);
    symbol('ContosoViewOption', 'field', 'ContosoRentEquipmentTable');
    expect(check('ContosoViewOption::Details;')).toEqual([]);
  });

  it('accepts a variable declared with the enum', () => {
    expect(check('ContosoSelection selection = ContosoSelection::Sum;')).toEqual([]);
  });

  it('reports a wrong value with the real ones', () => {
    const [v, ...rest] = check('ContosoSelection::Summ;');
    expect(rest).toEqual([]);
    expect(v).toMatchObject({ kind: 'unknown-enum-value', severity: 'error' });
    expect(v.detail).toContain('Sum, Max');
  });

  it('only warns where a using directive may bring in a .NET enum of the name', () => {
    expect(check('using Contoso.Contracts;\nContosoSelection::Other;')[0].severity).toBe('warning');
    expect(check('Contoso.Contracts.ContosoSelection::Other;')).toEqual([]);
  });

  it('leaves the name to the index when the AOT has a type of it', () => {
    symbol('ContosoSelection', 'class');
    expect(check('ContosoSelection::Sum;')[0]?.kind).toBe('unknown-static-member');
  });

  it('still reports a name nobody defines', () => {
    expect(check('ContosoNoSuchEnum::Value;')[0].kind).toBe('unknown-type');
  });

  it('accepts enumNum and enumStr of a system enum', () => {
    expect(check('enumNum(ContosoSelection); enumStr(ContosoSelection);')).toEqual([]);
  });

  it('leaves a class the code declares itself alone', () => {
    expect(check('class ContosoSelection { }\nContosoSelection::construct();')).toEqual([]);
  });
});

describe('without the enums of the installed platform', () => {
  it('answers from the built-in list, and only warns about a value it does not have', () => {
    expect(check('SelectionField::Sum; FormViewOption::Details; IsolationLevel::Anything;')).toEqual([]);
    const [v] = check('SelectionField::Summ;');
    expect(v).toMatchObject({ kind: 'unknown-enum-value', severity: 'warning' });
    expect(v.detail).toContain('built in');
  });

  it('does so on an index without the table too', () => {
    index.db.exec('DROP TABLE system_enums');
    expect(findSystemEnum(index.db, 'SelectionField')).toMatchObject({ name: 'SelectionField', installed: false });
  });

  it('stops using that list once the index has the enums, but keeps the names no DLL has', () => {
    install(ENUM_DLL_OLD);
    refreshSystemEnums(index.db, [roots.packages]);
    expect(findSystemEnum(index.db, 'SelectionField')).toBeNull();
    expect(findSystemEnum(index.db, 'IsolationLevel')).toMatchObject({ installed: false });
  });
});

describe('get_object_info on a system enum', () => {
  const read = async (enumName: string) => {
    const r: any = await getEnumInfoTool(
      { method: 'tools/call', params: { name: 'x', arguments: { enumName } } } as any,
      {
        symbolIndex: index,
      } as any,
    );
    return { text: r.content[0].text as string, isError: !!r.isError };
  };

  it('gives the values of the installed platform', async () => {
    install(ENUM_DLL_OLD);
    refreshSystemEnums(index.db, [roots.packages]);
    const r = await read('ContosoSelection');
    expect(r.isError).toBe(false);
    expect(r.text).toContain('ContosoSelection::Max');
    expect(r.text).toContain('installed platform version');
  });

  it('gives the built-in values before the DLLs were read, and says so', async () => {
    const r = await read('FormViewOption');
    expect(r.text).toContain('FormViewOption::Details');
    expect(r.text).toContain('Built-in list');
  });

  it('still says not found for a name nobody defines', async () => {
    expect((await read('ContosoNoSuchEnum')).isError).toBe(true);
  });
});

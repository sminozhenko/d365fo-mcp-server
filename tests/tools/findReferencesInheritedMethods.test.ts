/**
 * find_references — "Owner.method" for a method the owner does not declare.
 *
 * DYNAMICSXREFDB records such a call under the type that declares the method: the nearest
 * parent table or class, else "/Tables/Common" for a table, map, view or data entity. The
 * owner's own path does not exist, so the lookup used to answer a searched "0". On a live
 * database InventTransOrigin.insert gave 0, with 15,098 references on Common.insert.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { XppSymbolIndex } from '../../src/metadata/symbolIndex';
import { findReferencesTool } from '../../src/tools/analysis/findReferences';
import { withStructuredContent } from '../../src/utils/structuredOutput';

let dir: string;
let index: XppSymbolIndex;

const tableXml = (name: string, parent?: string) =>
  `<AxTable><Name>${name}</Name>` +
  (parent !== undefined ? `<Extends>${parent}</Extends><SupportInheritance>Yes</SupportInheritance>` : '') +
  '<Fields /></AxTable>';

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inherited-callers-'));
  index = new XppSymbolIndex(':memory:');
  const add = (name: string, type: string, more: Record<string, unknown> = {}) =>
    index.addSymbol({ name, type, model: 'ContosoExt', filePath: path.join(dir, `${name}.xml`), ...more } as any);
  const method = (parentName: string, name: string) => add(name, 'method', { parentName });
  const table = async (name: string, parent?: string) => {
    add(name, 'table');
    await fs.writeFile(path.join(dir, `${name}.xml`), tableXml(name, parent));
  };

  await table('ContosoPlain');
  await table('ContosoParty', '');
  await table('ContosoPerson', 'ContosoParty');
  await table('ContosoEmployee', 'ContosoPerson');
  add('ContosoNoFile', 'table');
  method('ContosoParty', 'insert');
  await table('ContosoOwn');
  add('ContosoPlain', 'form');
  add('ContosoPlain', 'query');
  add('ContosoFormOnly', 'form');
  add('Caption', 'field', { parentName: 'ContosoPlain' });
  method('ContosoOwn', 'insert');
  add('ContosoMap', 'map', { extendsClass: 'common' });
  add('ContosoEntity', 'view', { signature: 'data-entity' });
  add('ContosoView', 'view');
  add('ContosoBase', 'class');
  method('ContosoBase', 'parmCaption');
  add('ContosoLeaf', 'class', { extendsClass: 'ContosoBase' });
  add('insert', 'method', { parentName: 'ContosoHelper' });
  add('ContosoHelper', 'class');
  add('ContosoOther', 'class');
});

afterAll(async () => {
  index.close?.();
  await fs.rm(dir, { recursive: true, force: true });
});

type Refs = Record<string, number | 'throws' | 'error'>;

async function run(args: Record<string, unknown>, refs: Refs, mode?: 'write-only', totalCapped = false) {
  const findReferences = vi.fn(async (objectPath: string) => {
    const n = refs[objectPath] ?? 0;
    if (n === 'throws') throw new Error('timeout');
    if (n === 'error') return { objectPath, count: 0, references: [], error: 'SQL error' };
    const references = Array.from({ length: Math.min(n, 3) }, (_, i) => ({
      sourcePath: `/Classes/Caller${i}/Methods/run`,
      sourceModule: 'M',
      line: 10 + i,
      column: 1,
      referenceType: 'call',
      callerClass: `Caller${i}`,
      callerMethod: 'run',
    }));
    return {
      objectPath,
      count: references.length,
      total: n,
      metadataTotal: 0,
      ...(totalCapped ? { totalCapped } : {}),
      references,
    };
  });
  const ctx = {
    symbolIndex: index,
    bridge: { isReady: true, metadataAvailable: true, xrefAvailable: true, findReferences },
  } as any;
  const result = await findReferencesTool(
    { method: 'tools/call', params: { name: 'find_references', arguments: args } } as any,
    ctx,
    mode as any,
  );
  const out = withStructuredContent('find_references', result);
  return {
    text: out.content[0].text as string,
    json: out.structuredContent as Record<string, unknown>,
    asked: findReferences.mock.calls.map(c => c[0]),
  };
}

const COMMON_INSERT = '/Tables/Common/Methods/insert';

describe('find_references — a method the table inherits from Common', () => {
  it('says the callers are not known instead of a count of zero', async () => {
    const { text, json } = await run(
      { targetName: 'ContosoPlain.insert', targetType: 'method' },
      { [COMMON_INSERT]: 15098 },
    );
    expect(text).toContain('**Result:** not known for `ContosoPlain` — this is NOT a count of zero');
    expect(text).toContain('`ContosoPlain` does not declare `insert`');
    expect(text).toContain('15098');
    expect(text).not.toContain('**Total');
    expect(json).toMatchObject({ searched: false, recordedUnder: COMMON_INSERT, recordedUnderTotal: 15098 });
    expect(json).not.toHaveProperty('total');
  });

  it.each(['ContosoMap', 'ContosoEntity', 'ContosoView'])('does so for %s, which is not a table', async owner => {
    const { json } = await run(
      { targetName: `${owner}.update`, targetType: 'method' },
      { '/Tables/Common/Methods/update': 7 },
    );
    expect(json).toMatchObject({ searched: false, recordedUnder: '/Tables/Common/Methods/update' });
  });

  it.each(['doUpdate', 'write', 'selectForUpdate'])('needs no list of methods: %s', async method => {
    const { json } = await run({ targetName: `ContosoPlain.${method}` }, { [`/Tables/Common/Methods/${method}`]: 7 });
    expect(json).toMatchObject({ searched: false, recordedUnderTotal: 7 });
  });

  it('says what the suggested list does not show', async () => {
    const { text } = await run({ targetName: 'ContosoPlain.insert' }, { [COMMON_INSERT]: 9 });
    expect(text).toContain('not which method that code calls: confirm a caller in its source');
    expect(text).toContain("It can miss calls on `this` in the object's own methods, on a variable declared outside");
  });

  it('answers an AOT path the same way', async () => {
    const { json } = await run({ targetName: '/Tables/ContosoPlain/Methods/insert' }, { [COMMON_INSERT]: 7 });
    expect(json).toMatchObject({ searched: false, recordedUnder: COMMON_INSERT });
  });

  it('answers a name in another case the same way', async () => {
    const { json } = await run({ targetName: 'contosoplain.insert', targetType: 'method' }, { [COMMON_INSERT]: 7 });
    expect(json).toMatchObject({ searched: false, recordedUnder: COMMON_INSERT });
  });

  it('names the writes that are recorded elsewhere or nowhere, for the write methods only', async () => {
    const insert = await run({ targetName: 'ContosoPlain.insert' }, { [COMMON_INSERT]: 7 });
    expect(insert.text).toContain('`write()`');
    expect(insert.text).toContain('insert_recordset');
    expect(insert.text).toContain('`doInsert()`');
    const remove = await run({ targetName: 'ContosoPlain.delete' }, { '/Tables/Common/Methods/delete': 7 });
    expect(remove.text).toContain('delete_from');
    expect(remove.text).not.toContain('`write()`');
    const other = await run(
      { targetName: 'ContosoPlain.selectForUpdate' },
      { '/Tables/Common/Methods/selectForUpdate': 7 },
    );
    expect(other.text).not.toContain('recordset');
  });
});

describe('find_references — a method a parent declares', () => {
  it('points a child table to the parent, not to Common', async () => {
    const { text, json, asked } = await run(
      { targetName: 'ContosoEmployee.insert', targetType: 'method' },
      { '/Tables/ContosoParty/Methods/insert': 154, [COMMON_INSERT]: 9 },
    );
    expect(json).toMatchObject({
      searched: false,
      recordedUnder: '/Tables/ContosoParty/Methods/insert',
      recordedUnderTotal: 154,
    });
    expect(text).toContain('`ContosoParty.insert`');
    expect(asked).not.toContain(COMMON_INSERT);
  });

  it('goes on to Common when no parent table declares it', async () => {
    const { json } = await run({ targetName: 'ContosoEmployee.doInsert' }, { '/Tables/Common/Methods/doInsert': 9 });
    expect(json).toMatchObject({ recordedUnder: '/Tables/Common/Methods/doInsert' });
  });

  it('says a parent table is not ruled out when the table file cannot be read', async () => {
    const { text } = await run({ targetName: 'ContosoNoFile.insert' }, { [COMMON_INSERT]: 9 });
    expect(text).toContain('parent table');
  });

  it('points a child class to the class that declares it', async () => {
    const { json } = await run(
      { targetName: 'ContosoLeaf.parmCaption', targetType: 'method' },
      { '/Classes/ContosoBase/Methods/parmCaption': 355 },
    );
    expect(json).toMatchObject({
      searched: false,
      recordedUnder: '/Classes/ContosoBase/Methods/parmCaption',
      recordedUnderTotal: 355,
    });
  });
});

describe('find_references — what the number covers', () => {
  it('names `next` for a class only: in a table extension it is recorded under the table', async () => {
    const table = await run({ targetName: 'ContosoPlain.insert' }, { [COMMON_INSERT]: 9 });
    expect(table.text).toContain('`super()`');
    expect(table.text).not.toContain('`next`');
    const cls = await run({ targetName: 'ContosoLeaf.parmCaption' }, { '/Classes/ContosoBase/Methods/parmCaption': 9 });
    expect(cls.text).toContain('`next`');
  });

  it('marks a lower bound in the JSON too', async () => {
    const exact = await run({ targetName: 'ContosoPlain.insert' }, { [COMMON_INSERT]: 9 });
    expect(exact.json).not.toHaveProperty('recordedUnderTotalIsLowerBound');
    const capped = await run({ targetName: 'ContosoPlain.insert' }, { [COMMON_INSERT]: 20000 }, undefined, true);
    expect(capped.text).toContain('at least 20000');
    expect(capped.json).toMatchObject({ recordedUnderTotal: 20000, recordedUnderTotalIsLowerBound: true });
  });
});

describe('find_references — zeros that stay', () => {
  const zero = { searched: true, total: 0 };

  it('the table declares the method and nothing calls it', async () => {
    const { json, asked } = await run(
      { targetName: 'ContosoOwn.insert', targetType: 'method' },
      { [COMMON_INSERT]: 9 },
    );
    expect(json).toMatchObject(zero);
    expect(asked).not.toContain(COMMON_INSERT);
  });

  it('no type has such a method', async () => {
    expect((await run({ targetName: 'ContosoPlain.noSuchMethod' }, {})).json).toMatchObject(zero);
  });

  it('a class without a parent that declares it never gets the calls of Common', async () => {
    const { json, asked } = await run(
      { targetName: 'ContosoOther.insert', targetType: 'method' },
      { [COMMON_INSERT]: 9 },
    );
    expect(json).toMatchObject(zero);
    expect(asked).not.toContain(COMMON_INSERT);
  });

  it('a field, and a question about metadata only', async () => {
    expect(
      (await run({ targetName: 'ContosoPlain.insert', targetType: 'field' }, { [COMMON_INSERT]: 9 })).json,
    ).toMatchObject(zero);
    expect(
      (await run({ targetName: 'ContosoPlain.insert', referencedFrom: 'metadata' }, { [COMMON_INSERT]: 9 })).json,
    ).toMatchObject(zero);
  });

  it.each(['/Forms/ContosoPlain/Methods/dataSource', '/Queries/ContosoPlain/Methods/dataSource'])(
    'a form or query with the name of a table: %s',
    async targetName => {
      const { json } = await run({ targetName }, { '/Tables/Common/Methods/dataSource': 377 });
      expect(json).toMatchObject(zero);
    },
  );

  it('an owner the index has only as another kind of object', async () => {
    const { json } = await run({ targetName: 'ContosoFormOnly.insert', targetType: 'method' }, { [COMMON_INSERT]: 9 });
    expect(json).toMatchObject(zero);
  });

  it('an unused field with the name of a method of Common, unless a method is asked for', async () => {
    const refs = { '/Tables/Common/Methods/caption': 91, '/Tables/Common/Methods/Caption': 91 };
    expect((await run({ targetName: 'ContosoPlain.caption' }, refs)).json).toMatchObject(zero);
    const asMethod = await run({ targetName: 'ContosoPlain.Caption', targetType: 'method' }, refs);
    expect(asMethod.json).toMatchObject({ searched: false, recordedUnderTotal: 91 });
  });

  it('Common itself is not looked up twice', async () => {
    const { asked } = await run({ targetName: COMMON_INSERT }, {});
    expect(asked).toEqual([COMMON_INSERT]);
  });
});

describe('find_references — what cannot be checked', () => {
  it.each(['throws', 'error'] as const)('a second lookup that fails (%s) is not a zero', async failure => {
    const { text, json } = await run({ targetName: 'ContosoPlain.insert' }, { [COMMON_INSERT]: failure });
    expect(text).toContain('could not be read');
    expect(json).toMatchObject({ searched: false });
    expect(json).not.toHaveProperty('total');
  });

  it('an owner the index does not have gets a conditional answer', async () => {
    const { text, json } = await run(
      { targetName: 'ContosoUnknown.insert', targetType: 'method' },
      { [COMMON_INSERT]: 9 },
    );
    expect(text).toContain('If `ContosoUnknown` is a table, map, view or data entity');
    expect(json).toMatchObject({ searched: false, recordedUnder: COMMON_INSERT });
  });

  it('a write-only server keeps its note on extension classes and adds the place', async () => {
    const { text, json } = await run(
      { targetName: 'ContosoUnknown.insert', targetType: 'method' },
      { [COMMON_INSERT]: 9 },
      'write-only',
    );
    expect(text).toContain('methods added by [ExtensionOf] classes were NOT searched');
    expect(text).toContain(COMMON_INSERT);
    expect(json).toMatchObject({ searched: false, recordedUnderTotal: 9 });
  });
});

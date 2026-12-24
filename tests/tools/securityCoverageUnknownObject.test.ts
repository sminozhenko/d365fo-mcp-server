/**
 * security_info(mode="coverage") when no menu item is found.
 *
 * A name the index does not hold (misspelled, or a file never indexed) got the same
 * "No menu items found" as an object that has none, which reads as "not exposed".
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { XppSymbolIndex } from '../../src/metadata/symbolIndex';
import { securityCoverageInfoTool } from '../../src/tools/readers/securityCoverageInfo';

let tmpDir: string;
let index: XppSymbolIndex;

async function coverage(objectName: string, objectType?: string): Promise<string> {
  const result: any = await securityCoverageInfoTool(
    { method: 'tools/call', params: { name: 'security_info', arguments: { objectName, objectType } } } as any,
    { symbolIndex: index } as any,
  );
  expect(result.isError).toBeFalsy();
  return result.content[0].text;
}

const add = (name: string, type: string) =>
  index.addSymbol({ name, type: type as any, filePath: `/${type}/${name}.xml`, model: 'ContosoCore' });

const addExtension = (name: string, type: string, base: string) =>
  index.addSymbol({
    name,
    type: type as any,
    parentName: base,
    extendsClass: base,
    filePath: `/${type}/${name}.xml`,
    model: 'ContosoExt',
  });

const addPolicy = (primaryTable: string) =>
  index.db
    .prepare('INSERT INTO security_policies (policy_name, primary_table, model) VALUES (?, ?, ?)')
    .run('ContosoRentPolicy', primaryTable, 'ContosoCore');

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sec-coverage-unknown-'));
  const dir = path.join(tmpDir, 'ContosoCore', 'menu-item-displays');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, 'ContosoRentOverview.json'),
    JSON.stringify({ name: 'ContosoRentOverview', targetObject: 'ContosoRentEquipmentForm', model: 'ContosoCore' }),
  );
  index = new XppSymbolIndex(':memory:', ':memory:');
  await index.indexMetadataDirectory(tmpDir, 'ContosoCore');
  add('ContosoRentEquipmentForm', 'form');
  add('ContosoRentLookup', 'form');
});

afterEach(async () => {
  index.close?.();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('security coverage of a name the index does not hold', () => {
  it.each([undefined, 'form', 'table', 'menu-item'])('says the coverage is unknown (objectType %s)', async type => {
    const text = await coverage('ContosoRentEquipmentFrom', type);
    expect(text).toContain('"ContosoRentEquipmentFrom" is not in the symbol index: coverage unknown');
    expect(text).toContain('update_symbol_index(filePath=');
    expect(text).not.toContain('No menu items found');
    // No second warning about a table that may not be one.
    expect(text).not.toContain('Row-level security');
  });

  it('still shows row-level security policies stored under the name', async () => {
    addPolicy('ContosoRentMissingTable');
    const text = await coverage('ContosoRentMissingTable');
    expect(text).toContain('ContosoRentPolicy');
    expect(text).toContain('coverage unknown');
  });

  it('answers from the menu item when one targets the name', async () => {
    index.db.prepare("DELETE FROM symbols WHERE type = 'form'").run();
    expect(await coverage('ContosoRentEquipmentForm')).toContain('Exposed via 1 menu item(s)');
  });
});

describe('security coverage of an extension', () => {
  const base = 'ContosoRentEquipmentForm';

  it.each([undefined, 'form', 'table'])('answers with the object it extends (objectType %s)', async type => {
    addExtension(`${base}.ContosoExt`, 'form-extension', base);
    const text = await coverage(`${base}.contosoext`, type);
    expect(text).toContain(`Security coverage for: ${base} (form), the object that ${base}.ContosoExt extends`);
    expect(text).toContain('Exposed via 1 menu item(s)');
  });

  it('answers a class extension with the object it extends, not with the class', async () => {
    add('ContosoRentForm_Extension', 'class');
    addExtension('ContosoRentForm_Extension', 'class-extension', base);
    const text = await coverage('ContosoRentForm_Extension', 'class');
    expect(text).toContain(`${base} (form), the object that ContosoRentForm_Extension extends`);
    expect(text).toContain('Exposed via 1 menu item(s)');
  });

  it('does not pick a type when a class extension can mean a table or a form', async () => {
    add(base, 'table');
    addExtension('ContosoRent_Extension', 'class-extension', base);
    expect(await coverage('ContosoRent_Extension')).toContain(`Security coverage for: ${base}, the object that`);
  });

  it('follows objectType when a form and a table extension share a name', async () => {
    add(base, 'table');
    addExtension(`${base}.ContosoExt`, 'form-extension', base);
    addExtension(`${base}.ContosoExt`, 'table-extension', base);
    expect(await coverage(`${base}.ContosoExt`, 'table')).toContain(`${base} (table), the object that`);
    expect(await coverage(`${base}.ContosoExt`)).toContain(`${base} (form), the object that`);
  });

  it('answers a menu item extension with the menu item', async () => {
    addExtension('ContosoRentOverview.ContosoExt', 'menu-item-display-extension', 'ContosoRentOverview');
    const text = await coverage('ContosoRentOverview.ContosoExt');
    expect(text).toContain('ContosoRentOverview (menu-item), the object that');
    expect(text).toContain('Exposed via 1 menu item(s)');
  });

  it('does not answer an extension of another kind with a form of the same name', async () => {
    add(base, 'query');
    addExtension(`${base}.ContosoExt`, 'query-extension', base);
    const text = await coverage(`${base}.ContosoExt`);
    expect(text).toContain(`Not available: this extends the query ${base}`);
    expect(text).not.toContain('Exposed via');
    expect(text).not.toContain('No menu items found');
  });

  it('says unknown when the object it extends is not indexed, without spelling advice', async () => {
    addExtension('ContosoRentMissing.ContosoExt', 'form-extension', 'ContosoRentMissing');
    const text = await coverage('ContosoRentMissing.ContosoExt');
    expect(text).toContain('"ContosoRentMissing" is not in the symbol index');
    expect(text).toContain('update_symbol_index(filePath=');
    expect(text).not.toContain('spelling');
  });

  it.each([
    ['table', `${base} (table), the object that`],
    ['form', `${base} (form), the object that`],
    ['class', `${base}, the object that`],
  ])('uses objectType %s when a class extension can mean a table or a form', async (type, header) => {
    add(base, 'table');
    add('ContosoRent_Extension', 'class');
    addExtension('ContosoRent_Extension', 'class-extension', base);
    expect(await coverage('ContosoRent_Extension', type)).toContain(`Security coverage for: ${header}`);
  });

  it('answers a class extension of a view with the view', async () => {
    add('ContosoRentView', 'view');
    addExtension('ContosoRentView_Extension', 'class-extension', 'ContosoRentView');
    expect(await coverage('ContosoRentView_Extension')).toContain('No menu items found targeting: ContosoRentView');
  });

  it.each([undefined, 'form'])('names the kind of an extension it does not trace (objectType %s)', async type => {
    addExtension('ContosoRentEntity.ContosoExt', 'data-entity-extension', 'ContosoRentEntity');
    expect(await coverage('ContosoRentEntity.ContosoExt', type)).toContain('extends the data entity ContosoRentEntity');
  });
});

describe('security coverage in an older database', () => {
  it('answers without the menu item table', async () => {
    index.db.exec('DROP TABLE menu_item_targets');
    expect(await coverage('ContosoRentEquipmentFrom')).toContain('coverage unknown');
    expect(await coverage('ContosoRentLookup')).toContain('No menu items found targeting: ContosoRentLookup');
  });
});

describe('security coverage of an indexed object', () => {
  it('keeps the "none" reply for an object without a menu item', async () => {
    const text = await coverage('ContosoRentLookup');
    expect(text).toContain('No menu items found targeting: ContosoRentLookup');
    expect(text).not.toContain('coverage unknown');
  });

  it('keeps the "none" reply for an object of a type objectType does not take', async () => {
    add('ContosoRentView', 'view');
    expect(await coverage('contosorentview')).toContain('No menu items found targeting: ContosoRentView');
  });

  it.each([
    ['contosorentoverview', 'class', 'ContosoRentOverview (menu-item)'],
    ['contosorentequipmentform', 'table', 'ContosoRentEquipmentForm (form)'],
  ])('answers %s asked for as a %s as what it is', async (name, type, header) => {
    const text = await coverage(name, type);
    expect(text).toContain(`Security coverage for: ${header}`);
    expect(text).toContain('Exposed via 1 menu item(s)');
  });

  it('answers a class that is no extension as a class', async () => {
    add('ContosoRentRun', 'class');
    index.db
      .prepare(
        'INSERT INTO menu_item_targets (menu_item_name, menu_item_type, target_object, model) VALUES (?, ?, ?, ?)',
      )
      .run('ContosoRentRunItem', 'action', 'ContosoRentRun', 'ContosoCore');
    const text = await coverage('ContosoRentRun');
    expect(text).toContain('Security coverage for: ContosoRentRun (class)\n');
    expect(text).toContain('Exposed via 1 menu item(s)');
  });

  it('keeps the type asked for when the name exists in that type too', async () => {
    add('ContosoRentLookup', 'table');
    expect(await coverage('ContosoRentLookup', 'table')).toContain('ContosoRentLookup (table)');
  });
});

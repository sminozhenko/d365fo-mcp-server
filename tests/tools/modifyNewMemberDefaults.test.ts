/**
 * add-field and add-relation on a table complete what they add (AutoReport, relation properties)
 * and leave the rest of the table alone.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { directXmlSetRelationOnDelete } from '../../src/tools/write/directXmlWriters';
import { guardWrittenFile } from '../../src/tools/write/writtenFileGuard';
import { applyNewMemberDefaults } from '../../src/tools/xml/tableBpDefaults';

const field = (name: string) =>
  `\t\t<AxTableField xmlns=""\n\t\t\ti:type="AxTableFieldString">\n\t\t\t<Name>${name}</Name>\n\t\t</AxTableField>\n`;
const relation = (name: string) =>
  `\t\t<AxTableRelation>\n\t\t\t<Name>${name}</Name>\n\t\t\t<RelatedTable>${name}</RelatedTable>\n\t\t\t<Constraints />\n\t\t</AxTableRelation>\n`;
const table = (fields: string[], relations: string[], root = 'AxTable') =>
  `<?xml version="1.0" encoding="utf-8"?>\n<${root} xmlns:i="http://www.w3.org/2001/XMLSchema-instance">\n` +
  `\t<Name>ContosoRentTable</Name>\n\t<FieldGroups>\n\t\t<AxTableFieldGroup>\n\t\t\t<Name>AutoReport</Name>\n\t\t\t<Fields />\n` +
  `\t\t</AxTableFieldGroup>\n\t</FieldGroups>\n\t<Fields>\n${fields.map(field).join('')}\t</Fields>\n` +
  `\t<Relations>\n${relations.map(relation).join('')}\t</Relations>\n</${root}>\n`;

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'new-member-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

async function modify(before: string, after: string, operation: string, args: Record<string, unknown> = {}) {
  const file = path.join(dir, 'ContosoRentTable.xml');
  await fs.writeFile(file, after);
  const note = await guardWrittenFile(file, before, operation, args);
  return { note, xml: (await fs.readFile(file, 'utf-8')).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n') };
}

describe('add-field and add-relation complete what they add', () => {
  it('puts the new field, and only that one, in AutoReport', async () => {
    const r = await modify(table(['Old'], []), table(['Old', 'Note'], []), 'add-field', { fieldName: 'Note' });
    expect([...r.xml.matchAll(/<DataField>(\w+)</g)].map(m => m[1])).toEqual(['Note']);
    expect(r.note).toContain('field group AutoReport: Note');
  });

  it('completes the new relation, and only that one', async () => {
    const r = await modify(table(['A'], ['CustTable']), table(['A'], ['CustTable', 'VendTable']), 'add-relation');
    const [, cust, vend] = r.xml.split('<AxTableRelation>');
    expect(cust).not.toContain('OnDelete');
    expect(vend).toContain('<OnDelete>Restricted</OnDelete>');
    expect(vend).toContain('<RelationshipType>Association</RelationshipType>');
  });

  it('leaves a field that is in another group where it is', async () => {
    const other = (xml: string) =>
      xml.replace(
        '\t</FieldGroups>',
        '\t\t<AxTableFieldGroup>\n\t\t\t<Name>Overview</Name>\n\t\t\t<Fields>\n\t\t\t\t<AxTableFieldGroupField>\n' +
          '\t\t\t\t\t<DataField>Note</DataField>\n\t\t\t\t</AxTableFieldGroupField>\n\t\t\t</Fields>\n\t\t</AxTableFieldGroup>\n\t</FieldGroups>',
      );
    const after = other(table(['Old', 'Note'], []));
    const r = await modify(table(['Old'], []), after, 'add-field', { fieldName: 'Note' });
    expect(r.xml).toBe(after);
  });

  it('leaves the field to a later step of the call that groups it', async () => {
    const after = table(['Old', 'Note'], []);
    const r = await modify(table(['Old'], []), after, 'add-field', { batchAdvice: { fieldGroupedLater: true } });
    expect(r.xml).toBe(after);
  });

  it.each([
    ['on one line', (xml: string) => xml.replace(/\n\t*/g, ' ')],
    ['unevenly indented', (xml: string) => xml.replace(/^\t(?=<)/gm, '   ').replace(/^\t\t(?=<)/gm, '    ')],
    ['with Windows line endings', (xml: string) => xml.replace(/\n/g, '\r\n')],
  ])('knows the old fields and relations of a file %s', async (_n, layout) => {
    const before = layout(table(['Old1', 'Old2'], ['CustTable']));
    const r = await modify(before, table(['Old1', 'Old2', 'Note'], ['CustTable']), 'add-field');
    expect([...r.xml.matchAll(/<DataField>(\w+)</g)].map(m => m[1])).toEqual(['Note']);
    expect(r.xml).not.toContain('OnDelete');
  });

  it('keeps Windows line endings', () => {
    const crlf = (xml: string) => xml.replace(/\n/g, '\r\n');
    const { xml } = applyNewMemberDefaults(crlf(table(['A'], [])), crlf(table(['A', 'Note'], ['VendTable'])));
    expect(xml).toContain('<DataField>Note</DataField>\r\n');
    expect(xml).not.toMatch(/[^\r]\n/);
  });

  it('loses no edit that overlaps with it', async () => {
    const file = path.join(dir, 'ContosoRentTable.xml');
    for (let i = 0; i < 10; i++) {
      await fs.writeFile(file, table(['A', 'Note'], ['CustTable']));
      await Promise.all([
        guardWrittenFile(file, table(['A'], ['CustTable']), 'add-field', {}),
        directXmlSetRelationOnDelete(file, 'ContosoRentTable', 'CustTable', 'Cascade'),
      ]);
      const xml = await fs.readFile(file, 'utf-8');
      expect(xml).toContain('<DataField>Note</DataField>');
      expect(xml).toContain('<OnDelete>Cascade</OnDelete>');
    }
  });

  it('writes the OnDelete that was asked for when the writer did not', async () => {
    const r = await modify(table(['A'], []), table(['A'], ['VendTable']), 'add-relation', {
      relationName: 'VendTable',
      relationOnDelete: 'None',
    });
    expect(r.xml).toContain('<OnDelete>None</OnDelete>');
  });

  it.each([
    ['another operation', 'modify-property', 'AxTable'],
    ['a table extension', 'add-field', 'AxTableExtension'],
  ])('changes nothing for %s', async (_n, operation, root) => {
    const after = table(['Old', 'Note'], ['VendTable'], root);
    const r = await modify(table(['Old'], [], root), after, operation);
    expect(r.xml).toBe(after);
    expect(r.note).not.toContain('BP defaults');
  });
});

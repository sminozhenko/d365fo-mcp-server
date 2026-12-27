/** find_references for a label: the uses in report designs, which only the symbol index has. */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CallToolRequest } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearObjectRows, writeObjectRows } from '../../src/metadata/objectRows';
import { reportLabelUses } from '../../src/metadata/reportLabels';
import { XppSymbolIndex } from '../../src/metadata/symbolIndex';
import { findReferencesTool } from '../../src/tools/analysis/findReferences';
import { indexOneFile } from '../../src/tools/sdlc/updateSymbolIndex';
import { structuredSize, withStructuredContent } from '../../src/utils/structuredOutput';

describe('reportLabelUses', () => {
  it('reads the labels of the escaped design with their element and count', () => {
    const xml =
      '<AxReport><Text>&lt;Hidden&gt;=iif(Fields!A.Value = Labels!@SYS5209, true, Labels!@SYS5209)&lt;/Hidden&gt;\n' +
      '&lt;Value&gt;=Labels!@ContosoExt:Order &amp;amp; "x"&lt;/Value&gt;&lt;Value&gt;=Labels!@SYS5209.Value&lt;/Value&gt;</Text></AxReport>';
    expect(reportLabelUses(xml)).toEqual([
      { label: '@SYS5209', place: 'Hidden', uses: 2 },
      { label: '@ContosoExt:Order', place: 'Value', uses: 1 },
      { label: '@SYS5209', place: 'Value', uses: 1 },
    ]);
  });

  it('is not misled by a comparison or by an element with attributes', () => {
    const xml = '&lt;Value Name="a"&gt;=iif(1 &amp;lt;&amp;gt; 2, Labels!@SYS1, "")&lt;/Value&gt;';
    expect(reportLabelUses(xml)).toEqual([{ label: '@SYS1', place: 'Value', uses: 1 }]);
  });

  it('reads an expression in a plain element', () => {
    expect(reportLabelUses('<Caption>=Labels!@SYS1</Caption>')).toEqual([
      { label: '@SYS1', place: 'Caption', uses: 1 },
    ]);
  });

  it('leaves out a caption or prompt without an expression, which the database records', () => {
    expect(reportLabelUses('<Caption>@SYS1</Caption>&lt;Prompt&gt;@SYS1&lt;/Prompt&gt;')).toEqual([]);
  });
});

const open: XppSymbolIndex[] = [];
afterEach(() => {
  for (const ix of open.splice(0)) ix.close();
  vi.unstubAllEnvs();
});

const design = (label: string) => `&lt;Hidden&gt;=Labels!${label}&lt;/Hidden&gt;`;

/** Reports as [name, model, xml]; without xml: indexed before the labels were read. */
function makeIndex(...reports: Array<[name: string, model: string, xml?: string]>): XppSymbolIndex {
  const ix = new XppSymbolIndex(':memory:', ':memory:');
  open.push(ix);
  for (const [name, model, xml] of reports) {
    const data = xml === undefined ? {} : { labelUses: reportLabelUses(xml) };
    writeObjectRows(ix, { type: 'report', name, model, filePath: `${name}.xml`, data });
  }
  return ix;
}

const RECORDED = [{ sourcePath: 'Enum/ABC/EnumValue/A?Label', sourceModule: 'ApplicationSuite', line: 0, column: 0 }];

async function ask(
  symbolIndex: unknown,
  args: Record<string, unknown>,
  references: unknown[] = [],
  xrefAvailable = true,
): Promise<any> {
  const bridge = {
    isReady: true,
    metadataAvailable: true,
    xrefAvailable,
    findReferences: vi.fn(async () => ({ count: references.length, references })),
  };
  return findReferencesTool(
    { method: 'tools/call', params: { name: 'find_references', arguments: args } } as CallToolRequest,
    { symbolIndex, bridge } as any,
  );
}

describe('find_references for a label in report designs', () => {
  it('lists the reports when the database has no reference', async () => {
    const ix = makeIndex(['CustInvoice', 'Foundation', design('@SYS5209')]);
    const result = await ask(ix, { targetName: '@SYS5209' });
    const text = result.content[0].text;
    expect(text).toContain('**Total References Found:** 1');
    expect(withStructuredContent('find_references', result).structuredContent).toMatchObject({
      total: 1,
      reportDesigns: 1,
    });
    expect(text).toContain('## Report designs (1)');
    expect(text).toContain('- CustInvoice [Foundation]: Hidden');
    expect(text).not.toContain('were not searched');
  });

  it('names them under the total of the database, in the text and in the data', async () => {
    const ix = makeIndex(['CustInvoice', 'Foundation', design('@SYS5209')]);
    const result = await ask(ix, { targetName: '@SYS5209' }, RECORDED);
    expect(result.content[0].text).toMatch(/\*\*Total:\*\* 1 .*\n\*\*Not in the database:\*\* the design of 1 report/);
    expect(withStructuredContent('find_references', result).structuredContent).toMatchObject({
      total: 1,
      reportDesigns: 1,
    });
  });

  it.each(['@sys5209', '/Labels/@SYS5209', 'SYS5209'])('accepts the target written as %s', async targetName => {
    const ix = makeIndex(['CustInvoice', 'Foundation', design('@SYS5209')]);
    const text = (await ask(ix, { targetName, targetType: 'label' })).content[0].text;
    expect(text).toContain('CustInvoice');
  });

  it('does not take a longer label id for the label', async () => {
    const ix = makeIndex(['CustInvoice', 'Foundation', design('@SYS52091')]);
    expect((await ask(ix, { targetName: '@SYS5209' })).content[0].text).toContain('**Total References Found:** 0');
  });

  it('lists them without a cross-reference database too', async () => {
    const ix = makeIndex(['CustInvoice', 'Foundation', design('@SYS5209')]);
    const text = (await ask(ix, { targetName: '@SYS5209' }, [], false)).content[0].text;
    expect(text).toContain('requires the cross-reference database');
    expect(text).toContain('- CustInvoice [Foundation]: Hidden');
  });

  it('lists the same report of two models, and respects the limit', async () => {
    const ix = makeIndex(
      ['CustInvoice', 'Foundation', design('@SYS5209')],
      ['CustInvoice', 'ApplicationSuite', design('@SYS5209')],
    );
    expect((await ask(ix, { targetName: '@SYS5209' })).content[0].text).toContain('## Report designs (2)');
    expect((await ask(ix, { targetName: '@SYS5209', limit: 1 })).content[0].text).toContain('(1 of 2)');
  });

  it('removes only the rows of the report that goes', async () => {
    const ix = makeIndex(
      ['CustInvoice', 'Foundation', design('@SYS5209')],
      ['CustInvoice', 'ContosoExt', design('@SYS5209')],
    );
    clearObjectRows(ix.db, 'report', 'CustInvoice', 'contosoext');
    clearObjectRows(ix.db, 'class', 'CustInvoice', 'Foundation');
    const text = (await ask(ix, { targetName: '@SYS5209' })).content[0].text;
    expect(text).toContain('CustInvoice [Foundation]');
    expect(text).not.toContain('[ContosoExt]');
  });

  it('answers 0 with the scope note when MODEL_SCOPE hides every report', async () => {
    vi.stubEnv('CUSTOM_MODELS', 'ContosoExt,ContosoOther');
    vi.stubEnv('MODEL_SCOPE', 'ContosoExt');
    const ix = makeIndex(['ContosoOtherReport', 'ContosoOther', design('@SYS5209')]);
    const text = (await ask(ix, { targetName: '@SYS5209' })).content[0].text;
    expect(text).toContain('**Total References Found:** 0');
    expect(text).toContain('Model scope: 1 result');
  });

  it('counts a report whose file could not be read as not searched', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-labels-'));
    const file = path.join(dir, 'ContosoExt', 'ContosoExt', 'AxReport', 'ContosoReport.xml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    try {
      const ix = makeIndex();
      await indexOneFile(file, { symbolIndex: ix } as any);
      expect((await ask(ix, { targetName: '@SYS5209' })).content[0].text).toContain('design of 1 report(s) were not');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says how many reports were not read', async () => {
    const ix = makeIndex(['CustInvoice', 'Foundation', design('@SYS5209')], ['CustAging', 'Foundation']);
    const text = (await ask(ix, { targetName: '@SYS5209' })).content[0].text;
    expect(text).toContain('Labels in the design of 1 report(s) were not searched');
  });

  it('counts a report without labels as read', async () => {
    const text = (await ask(makeIndex(['CustAging', 'Foundation', '']), { targetName: '@SYS5209' })).content[0].text;
    expect(text).toContain('**Total References Found:** 0');
    expect(text).not.toContain('were not searched');
  });

  it('says so when the index is from before the table', async () => {
    const ix = makeIndex();
    ix.db.exec('DROP TABLE label_uses');
    expect((await ask(ix, { targetName: '@SYS5209' }, RECORDED)).content[0].text).toContain('were not searched');
  });

  it('leaves them out when only code is asked for', async () => {
    const ix = makeIndex(['CustInvoice', 'Foundation', design('@SYS5209')]);
    const text = (await ask(ix, { targetName: '@SYS5209', referencedFrom: 'code' })).content[0].text;
    expect(text).toContain('**Total References Found:** 0');
    expect(text).not.toContain('CustInvoice');
  });

  it('lists custom models first and leaves out those outside MODEL_SCOPE', async () => {
    vi.stubEnv('CUSTOM_MODELS', 'ZContosoExt,ContosoOther');
    vi.stubEnv('MODEL_SCOPE', 'ZContosoExt');
    const ix = makeIndex(
      ['CustInvoice', 'Foundation', design('@SYS5209')],
      ['ContosoReport', 'ZContosoExt', design('@SYS5209')],
      ['ContosoOtherReport', 'ContosoOther', design('@SYS5209')],
    );
    const text = (await ask(ix, { targetName: '@SYS5209' })).content[0].text;
    expect(text.indexOf('- ContosoReport')).toBeLessThan(text.indexOf('- CustInvoice'));
    expect(text).not.toContain('ContosoOtherReport');
    expect(text).toContain('Model scope: 1 result');
  });

  it('stays within the reply cap with many rows on both sides', async () => {
    const ix = makeIndex(
      ...Array.from({ length: 120 }, (_, i): [string, string, string] => [
        `ContosoRentalAgreementReport${i}`,
        'Foundation',
        `${design('@SYS5209')}&lt;Value&gt;=Labels!@SYS5209&lt;/Value&gt;`,
      ]),
    );
    const many = Array.from({ length: 400 }, (_, i) => ({
      sourcePath: `Form/ContosoRentWorkspace${i}/FormDesign/FormDesign/FormGroupControl/Main/FormButtonControl/Open?Text`,
      sourceModule: 'ContosoExt',
      line: 0,
      column: 0,
    }));
    const result = await ask(ix, { targetName: '@SYS5209', limit: 1000 }, many);
    expect(result.content[0].text).toMatch(/## Report designs \(\d+ of 120\)/);
    expect(result.content[0].text).toContain('do not fit in the reply');
    expect(structuredSize('find_references', result)).toBeLessThanOrEqual(16_000);
  });
});

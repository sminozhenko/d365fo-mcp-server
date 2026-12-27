/**
 * Label uses the cross-reference database does not record: literalStr() and attributes.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import path from 'path';
import { XppSymbolIndex } from '../../src/metadata/symbolIndex';
import { findReferencesTool } from '../../src/tools/analysis/findReferences';
import {
  findUnrecordedLabelUses,
  unrecordedLabelLines,
  unrecordedLabelUsesText,
} from '../../src/tools/analysis/unrecordedLabelUses';
import { structuredSize, withNotes, withStructuredContent } from '../../src/utils/structuredOutput';

describe('unrecordedLabelLines', () => {
  const lines = (source: string) => unrecordedLabelLines(source, '@ContosoExt:FromDate');

  it('finds a label in literalStr and in an attribute, with either quote and any case', () => {
    expect(
      lines('[SysOperationLabelAttribute(literalStr("@ContosoExt:FromDate"))]\npublic void parmFromDate() {}'),
    ).toEqual(['[SysOperationLabelAttribute(literalStr("@ContosoExt:FromDate"))]']);
    expect(lines("[DataMember,\n SysOperationLabel('@contosoext:fromdate')]\npublic void parmFromDate() {}")).toEqual([
      "SysOperationLabel('@contosoext:fromdate')]",
    ]);
    expect(lines('str label()\n{\n    return LITERALSTR ( "@ContosoExt:FromDate" );\n}')).toEqual([
      'return LITERALSTR ( "@ContosoExt:FromDate" );',
    ]);
  });

  it('finds an attribute after a comment and in a second block', () => {
    const source =
      '/// <summary>[x]</summary>\n/* [ */\n[Hookable(false)]\n[SysOperationLabel("@ContosoExt:FromDate")]\nvoid run() {}';
    expect(lines(source)).toEqual(['[SysOperationLabel("@ContosoExt:FromDate")]']);
  });

  it('finds a verbatim string in literalStr', () => {
    expect(lines('str label()\n{\n    return literalStr(@"@ContosoExt:FromDate");\n}')).toEqual([
      'return literalStr(@"@ContosoExt:FromDate");',
    ]);
  });

  it('leaves out what the database records, comments, and longer ids', () => {
    expect(lines('void run()\n{\n    info("@ContosoExt:FromDate");\n    a = b["@ContosoExt:FromDate"];\n}')).toEqual(
      [],
    );
    expect(lines('void run()\n{\n    // literalStr("@ContosoExt:FromDate")\n}')).toEqual([]);
    expect(lines('void run()\n{\n    x = literalStr("@ContosoExt:FromDateHelp");\n}')).toEqual([]);
  });

  it('reports each use of a method that has both forms, and not the recorded one', () => {
    expect(
      lines(
        '[SysOperationLabel("@ContosoExt:FromDate")]\nvoid run()\n{\n    x = literalStr("@ContosoExt:FromDate");\n    throw error("@ContosoExt:FromDate");\n}',
      ),
    ).toHaveLength(2);
  });
});

const open: Array<{ close?: () => void }> = [];
const dirs: string[] = [];
afterEach(() => {
  while (open.length) open.pop()!.close?.();
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

/** An index with one custom and one standard method that use labels in the unrecorded forms. */
function makeIndex(options: { fts?: boolean; formCode?: boolean } = {}): any {
  const ix: any = new XppSymbolIndex(':memory:', ':memory:', { methodSourceFts: options.fts ?? false } as any);
  open.push(ix);
  const add = (name: string, parentName: string, model: string, source: string, type = 'method') =>
    ix.addSymbol({
      name,
      type,
      parentName,
      filePath: `${parentName}.xml`,
      model,
      source,
      sourceSnippet: source.slice(0, 40),
    });
  add(
    'parmFromDate',
    'ContosoRentContract',
    'ContosoExt',
    '[DataMember,\n SysOperationLabel(literalStr("@ContosoExt:FromDate"))]\npublic TransDate parmFromDate()\n{\n    return fromDate;\n}',
  );
  add(
    'parmPrint',
    'BankPaymAdviceContract',
    'Foundation',
    '[SysOperationLabel("@SYS70782")]\npublic boolean parmPrint()\n{\n    return print;\n}',
  );
  add('run', 'BankPaymAdvicePrint', 'Foundation', 'void run()\n{\n    info("@SYS70782");\n}');
  if (options.formCode ?? true)
    add('init', 'ContosoRentTable', 'ContosoExt', 'void init()\n{\n    x = literalStr("@SYS70782");\n}', 'form-method');
  ix.rebuildFTS();
  return ix;
}

describe.each([
  ['the full-source FTS table', true],
  ['a scan', false],
])('findUnrecordedLabelUses with %s', (_name, fts) => {
  it('finds the uses in classes and forms, and not the recorded one', () => {
    const found = findUnrecordedLabelUses(makeIndex({ fts }), '@SYS70782', fts)!;
    expect(found.uses.map(u => `${u.model} ${u.owner}.${u.method}`)).toEqual([
      'ContosoExt ContosoRentTable.init',
      'Foundation BankPaymAdviceContract.parmPrint',
    ]);
    expect(found.hasFormCode).toBe(true);
  });

  it('finds a label with an underscore, and nothing for an unknown one', () => {
    const ix = makeIndex({ fts });
    ix.addSymbol({
      name: 'label',
      type: 'method',
      parentName: 'ContosoFeature',
      filePath: 'f.xml',
      model: 'ContosoExt',
      source: 'str label()\n{\n    return literalStr("@Contoso_Ext:From_Date");\n}',
    });
    expect(findUnrecordedLabelUses(ix, '@Contoso_Ext:From_Date', fts)!.uses).toHaveLength(1);
    expect(findUnrecordedLabelUses(ix, '@ContosoXExt:From_Date', fts)!.uses).toEqual([]);
  });
});

describe('findUnrecordedLabelUses', () => {
  it('scans only the custom models for a label file that only they have', () => {
    const ix = makeIndex();
    ix.getCustomModels = () => ['ContosoExt'];
    ix.getLabelFileIds = (_m: unknown, file: string) => [
      { model: file === 'ContosoExt' ? 'ContosoExt' : 'Foundation' },
    ];
    const db = ix.getReadDb();
    const prepare = vi.spyOn(db, 'prepare');
    expect(findUnrecordedLabelUses(ix, '@ContosoExt:FromDate', false)!.uses).toHaveLength(1);
    expect(prepare.mock.calls.some(([sql]) => /s\.model IN/.test(String(sql)))).toBe(true);
    prepare.mockClear();
    findUnrecordedLabelUses(ix, '@ApplicationPlatform:Abort', false);
    expect(prepare.mock.calls.some(([sql]) => /s\.model IN/.test(String(sql)))).toBe(false);
  });

  it('says when the index has no form code, and null when there is no index', () => {
    const found = findUnrecordedLabelUses(makeIndex({ formCode: false }), '@SYS70782', false)!;
    expect(unrecordedLabelUsesText(found, 'all', 50)).toContain('code in forms (rebuild the index');
    expect(findUnrecordedLabelUses({}, '@SYS70782', false)).toBeNull();
  });

  it('lists the uses in custom models first', () => {
    vi.stubEnv('CUSTOM_MODELS', 'ZContosoExt');
    const ix = makeIndex();
    ix.addSymbol({
      name: 'label',
      type: 'method',
      parentName: 'ContosoFeature',
      filePath: 'f.xml',
      model: 'ZContosoExt',
      source: 'str label()\n{\n    return literalStr("@SYS70782");\n}',
    });
    expect(findUnrecordedLabelUses(ix, '@SYS70782', false)!.uses[0].model).toBe('ZContosoExt');
  });
});

describe('unrecordedLabelUsesText', () => {
  const uses = (n: number, line = 'x') => ({
    uses: Array.from({ length: n }, (_, i) => ({
      owner: `ContosoContract${i}`,
      method: 'parm',
      model: 'ContosoExt',
      line,
    })),
    hasFormCode: true,
    hidden: 0,
    hiddenModels: [],
  });

  it('counts the uses it does not list, by limit, by rows and by size', () => {
    expect(unrecordedLabelUsesText(uses(80), 'all', 5)).toContain('(5 of 80)');
    expect(unrecordedLabelUsesText(uses(80), 'all', 500)).toContain('(50 of 80)');
    const long = unrecordedLabelUsesText(uses(80, 'y'.repeat(120)), 'all', 500);
    expect(long.length).toBeLessThan(5500);
    expect(long.match(/^- /gm)!.length).toBe(Number(/\((\d+) of 80\)/.exec(long)![1]));
  });
});

const bridgeWith = (references: any[]) => ({
  isReady: true,
  metadataAvailable: true,
  xrefAvailable: true,
  findReferences: vi.fn(async () => ({ count: references.length, references })),
});
const ask = async (ix: any, args: Record<string, unknown>, references: any[] = []) =>
  (await findReferencesTool(
    { params: { name: 'find_references', arguments: { targetType: 'label', ...args } } } as any,
    { symbolIndex: ix, bridge: bridgeWith(references) } as any,
  )) as any;
const RECORDED = [
  { sourcePath: '/Classes/BankPaymAdvicePrint/Methods/run', sourceModule: 'Foundation', line: 3, column: 5 },
];

describe('find_references for a label', () => {
  it('adds the uses the database leaves out to the ones it has, in the text and as a note', async () => {
    const result = await ask(makeIndex(), { targetName: '@SYS70782' }, RECORDED);
    const text = result.content[0].text;
    expect(text).toContain('**Total:** 1 reference(s) found');
    expect(text).toContain('## Not in the cross-reference database (2)');
    expect(text).toContain('- BankPaymAdviceContract.parmPrint [Foundation]: `[SysOperationLabel("@SYS70782")]`');
    expect(JSON.stringify(withNotes('find_references', result).structuredContent.notes)).toContain(
      'BankPaymAdviceContract.parmPrint',
    );
  });

  it('does not answer 0 for a label used only in literalStr', async () => {
    const text = (await ask(makeIndex(), { targetName: '@ContosoExt:FromDate' })).content[0].text;
    expect(text).toContain('**Total References Found:** 1');
    expect(text).toContain('ContosoRentContract.parmFromDate');
    expect(text).not.toContain('No references found');
  });

  it('says what it searched when there are no further uses', async () => {
    const text = (await ask(makeIndex(), { targetName: '@SYS1' }, RECORDED)).content[0].text;
    expect(text).toContain('No further use in literalStr() or in an attribute');
    expect(text).toContain('attributes on a class itself and report designs');
  });

  it('counts code uses without listing them when only metadata is asked for', async () => {
    const text = (await ask(makeIndex(), { targetName: '@SYS70782', referencedFrom: 'metadata' })).content[0].text;
    expect(text).toContain('**Total References Found:** 0');
    expect(text).toContain('2 use(s) in X++ code');
    expect(text).not.toContain('BankPaymAdviceContract.parmPrint');
  });

  it('reads the files of the custom models before it answers 0', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'label-uses-'));
    dirs.push(root);
    const file = path.join(root, 'AxClass', 'ContosoRentGroup.xml');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(
      file,
      '<AxClass>\n[SysOperationGroup("Main", "@ContosoExt:MainGroup", "1")]\nclass ContosoRentGroup {}\n</AxClass>',
    );
    const ix = makeIndex();
    ix.getCustomModels = () => ['ContosoExt'];
    ix.getModelFilePaths = () => [file];
    const used = (await ask(ix, { targetName: '@ContosoExt:MainGroup' })).content[0].text;
    expect(used).toContain('**Total References Found:** 1 in 1 object(s)');
    expect(used).toContain('ContosoRentGroup');
    expect(used).toContain('the cross-reference database has none');
    expect(used).not.toContain('no cross-reference database');
    const unused = (await ask(ix, { targetName: '@ContosoExt:Unused' })).content[0].text;
    expect(unused).toContain('**Total References Found:** 0');
    expect(unused).toContain('1 files');
    expect(unused).toContain('exactly as stored');
  });

  it('says so when the method source could not be searched', async () => {
    const text = (await ask({}, { targetName: '@SYS70782' }, RECORDED)).content[0].text;
    expect(text).toContain('could not be searched');
  });

  it('names the further uses under the total, also when that is 0', async () => {
    const metadata = [
      { sourcePath: 'Enum/ContosoStatus/EnumValue/Open?Label', sourceModule: 'ContosoExt', line: 0, column: 0 },
    ];
    const result = await ask(makeIndex(), { targetName: '@SYS70782', referencedFrom: 'code' }, metadata);
    expect(result.content[0].text).toMatch(
      /\*\*Total:\*\* 0 reference\(s\) found.*\n\*\*Not in the database:\*\* 2 more use\(s\), listed at the end/,
    );
    expect(withStructuredContent('find_references', result).structuredContent).toMatchObject({
      total: 0,
      unrecordedUses: 2,
    });
  });

  it.each(['/Labels/@SYS70782', 'SYS70782'])('accepts the target written as %s', async targetName => {
    expect((await ask(makeIndex(), { targetName }, RECORDED)).structuredContent.unrecordedUses).toBe(2);
  });

  it('uses the full-source FTS table when a build filled it', async () => {
    const ix = makeIndex({ fts: true });
    const prepare = vi.spyOn(ix.getReadDb(), 'prepare');
    expect((await ask(ix, { targetName: '@SYS70782' }, RECORDED)).structuredContent.unrecordedUses).toBe(2);
    expect(prepare.mock.calls.some(([sql]) => /symbols_source_fts MATCH/.test(String(sql)))).toBe(true);
  });

  it('stays within the reply cap with many rows on both sides', async () => {
    const ix = makeIndex();
    for (let i = 0; i < 120; i++) {
      ix.addSymbol({
        name: 'parmPrint',
        type: 'method',
        parentName: `ContosoPrintContract${i}`,
        filePath: 'c.xml',
        model: 'ContosoExt',
        source: `[SysOperationLabel("@SYS70782"), SysOperationHelpText("${'h'.repeat(80)}")]\nboolean parmPrint() {}`,
      });
    }
    const many = Array.from({ length: 400 }, (_, i) => ({
      sourcePath: `Form/ContosoRentWorkspace${i}/FormDesign/FormDesign/FormGroupControl/Main/FormButtonControl/Open?Text`,
      sourceModule: 'ContosoExt',
      line: 0,
      column: 0,
    }));
    const result = await ask(ix, { targetName: '@SYS70782', limit: 1000 }, many);
    expect(result.content[0].text).toContain('of 122)');
    expect(structuredSize('find_references', result)).toBeLessThanOrEqual(16_000);
  });

  describe('with a use only in a file, or outside MODEL_SCOPE', () => {
    /** The label is in one file of ContosoOther, which the index knows as a method when `indexed`. */
    const otherModel = (indexed: boolean) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'label-scope-'));
      dirs.push(root);
      const file = path.join(root, 'ContosoOtherContract.xml');
      fs.writeFileSync(file, '<AxClass>x = literalStr("@ContosoOther:X");</AxClass>');
      const ix = makeIndex();
      if (indexed) {
        ix.addSymbol({
          name: 'parm',
          type: 'method',
          parentName: 'ContosoOtherContract',
          filePath: file,
          model: 'ContosoOther',
          source: 'str parm()\n{\n    return literalStr("@ContosoOther:X");\n}',
        });
      }
      ix.getCustomModels = () => ['ContosoOther'];
      ix.getModelFilePaths = () => [file];
      return ix;
    };

    it('does not say that standard models were left out', async () => {
      const text = (await ask(otherModel(false), { targetName: '@ContosoOther:X' })).content[0].text;
      expect(text).toContain('ContosoOtherContract');
      expect(text).not.toContain('Standard models are not searched');
    });

    it.each([true, false])('leaves the use out and says so once (indexed: %s)', async indexed => {
      vi.stubEnv('CUSTOM_MODELS', 'ContosoExt,ContosoOther');
      vi.stubEnv('MODEL_SCOPE', 'ContosoExt');
      const text = (await ask(otherModel(indexed), { targetName: '@ContosoOther:X' })).content[0].text;
      expect(text).toContain('**Total References Found:** 0');
      expect(text).not.toContain('ContosoOtherContract');
      expect(text.match(/Model scope: 1 result/g)).toHaveLength(1);
      expect(text).not.toContain('have none either');
    });

    it('does not read the files with scope "standard"', async () => {
      const text = (await ask(otherModel(false), { targetName: '@ContosoOther:X', scope: 'standard' })).content[0].text;
      expect(text).toContain('**Total References Found:** 0');
      expect(text).not.toContain('files');
    });
  });
});

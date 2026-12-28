/** Reading the label uses of an AOT object (table label_uses). */
import { describe, it, expect } from 'vitest';
import { labelsInCode, labelUses } from '../../src/metadata/labelUses';

const short = (xml: string) => labelUses(xml).map(u => `${u.kind} ${u.member}?${u.property} ${u.label} ${u.uses}`);

describe('labelUses', () => {
  it('names the member and the property, and the object itself with no member', () => {
    expect(
      short(
        '<AxTable><Name>ContosoRentTable</Name><Label>@ContosoExt:Rent</Label><Fields><AxTableField>' +
          '<Name>Status</Name><HelpText>@SYS1</HelpText></AxTableField></Fields><Relations><AxTableRelation>' +
          '<Name>CustTable</Name><EntityRelationshipRole>@SYS2</EntityRelationshipRole></AxTableRelation></Relations></AxTable>',
      ),
    ).toEqual([
      'property ?Label @ContosoExt:Rent 1',
      'property Status?HelpText @SYS1 1',
      'property CustTable?EntityRelationshipRole @SYS2 1',
    ]);
  });

  it('counts a label once per place', () => {
    expect(short('<AxForm><Name>F</Name><Text>@SYS1</Text><Text>@sys1</Text></AxForm>')).toEqual([
      'property ?Text @SYS1 2',
    ]);
  });

  it('leaves out text that only contains a label, and XML comments', () => {
    expect(
      short('<AxEnum><Name>E</Name><Label>Mail to a@SYS1 now</Label><!-- <Label>@SYS2</Label> --></AxEnum>'),
    ).toEqual([]);
  });

  it('names the method, also of a form data source, and the class declaration', () => {
    expect(
      short(
        '<AxForm><Name>F</Name><SourceCode><Declaration><![CDATA[[Attr("@SYS1")]\nclass F {}]]></Declaration>' +
          '<DataSources><DataSource><Name>Orders</Name><Methods><Method><Name>init</Name>' +
          '<Source><![CDATA[void init() { info("@SYS2"); }]]></Source></Method></Methods></DataSource></DataSources>' +
          '</SourceCode></AxForm>',
      ),
    ).toEqual(['attribute ? @SYS1 1', 'code Orders.init? @SYS2 1']);
  });

  it('reads expressions in a report design, and a caption once', () => {
    expect(
      short(
        '<AxReport><Name>R</Name><Caption>@SYS1</Caption><Text>&lt;Value&gt;=Labels!@SYS2&lt;/Value&gt;</Text></AxReport>',
      ),
    ).toEqual(['property ?Caption @SYS1 1', 'report ?Value @SYS2 1']);
  });
});

describe('labelsInCode', () => {
  const kinds = (code: string) => labelsInCode(code).map(u => `${u.kind} ${u.label}`);

  it('tells literalStr, attributes and other strings apart', () => {
    expect(
      kinds(
        '/// <summary>[x]</summary>\n[Hookable(false)]\n[SysOperationLabel(literalStr("@SYS1")),\n SysOperationHelpText(\'@SYS2\')]\n' +
          'void run()\n{\n    x = LITERALSTR ( "@SYS3" );\n    throw error("@SYS4");\n    y = map["@SYS5"];\n    z = literalStr(@"@SYS6");\n}',
      ),
    ).toEqual(['attribute @SYS1', 'attribute @SYS2', 'literal @SYS3', 'code @SYS4', 'code @SYS5', 'literal @SYS6']);
  });

  it('finds the attribute of a member variable after code', () => {
    expect(kinds('class A\n{\n    int a;\n    // note\n    [DataMember("@SYS1")]\n    int b;\n}')).toEqual([
      'attribute @SYS1',
    ]);
  });

  it('leaves out comments, longer strings and other text', () => {
    expect(kinds('// "@SYS1"\n/* "@SYS2" */ info("@SYS3 and more"); info("@"); info("a@ContosoExt:B");')).toEqual([]);
  });
});

/** get_object_info(menu) on a host with only the database: the menu comes from its stored copy. */
import { gzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';

vi.mock('../../src/utils/metadataResolver', async orig => ({
  ...(await orig<typeof import('../../src/utils/metadataResolver')>()),
  resolveDbPathLocally: async () => null,
  remapDbPathLocally: async () => null,
}));
vi.mock('../../src/utils/objectFileLookup', async orig => ({
  ...(await orig<typeof import('../../src/utils/objectFileLookup')>()),
  findD365FileOnDisk: async () => null,
  findAotFilesInAllPackages: async () => [],
}));

import { XppSymbolIndex } from '../../src/metadata/symbolIndex';
import { getObjectInfoTool } from '../../src/tools/readers/getObjectInfo';

const XML = `<?xml version="1.0" encoding="utf-8"?>
<AxMenu xmlns:i="http://www.w3.org/2001/XMLSchema-instance">
	<Name>ContosoMain</Name>
	<Elements>
		<AxMenuElement xmlns="" i:type="AxMenuElementSubMenu">
			<Name>Setup</Name>
			<Elements />
		</AxMenuElement>
	</Elements>
</AxMenu>`;

it('reads the tree of a menu whose file is not on this host', async () => {
  const index = new XppSymbolIndex(':memory:', ':memory:');
  const filePath = '/home/vsts/work/1/s/PackagesLocalDirectory/Pkg/Model/AxMenu/ContosoMain.xml';
  index.addSymbol({ name: 'ContosoMain', type: 'menu', filePath, model: 'Model' } as any);
  index.db
    .prepare('INSERT INTO object_source (object_type, name, model, xml_gz, indexed_at) VALUES (?, ?, ?, ?, ?)')
    .run('menu', 'ContosoMain', 'Model', gzipSync(XML), '2026-12-28T10:00:00.000Z');
  const request = {
    method: 'tools/call',
    params: { name: 'get_object_info', arguments: { objectType: 'menu', name: 'ContosoMain' } },
  };
  const result = (await getObjectInfoTool(request as any, { symbolIndex: index } as any)) as any;
  expect(result.isError).toBeFalsy();
  expect(result.content[0].text).toContain('Setup');
  index.close();
});

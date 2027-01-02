/**
 * The join fields of a data entity. In the XML, Field belongs to JoinDataSource and
 * RelatedField to the joined data source itself, which readers take the wrong way round.
 */
import { describe, it, expect } from 'vitest';
import { tryBridgeDataEntity } from '../../src/bridge/bridgeAdapter.js';
import type { BridgeClient } from '../../src/bridge/bridgeClient.js';

describe('data entity join fields', () => {
  it('shows each data source below its parent, with both sides of the join', async () => {
    const dataSources = [
      { name: 'Rent', table: 'ContosoRentTable' },
      {
        name: 'Line',
        table: 'ContosoRentLine',
        joinSource: 'Rent',
        linkType: 'InnerJoin',
        relations: [
          { joinDataSource: 'Rent', field: 'RentId', relatedField: 'RentIdRef' },
          { joinDataSource: 'Rent', field: 'Version', relatedField: 'RentVersion' },
        ],
      },
      {
        name: 'Item',
        table: 'InventTable',
        joinSource: 'Line',
        linkType: 'OuterJoin',
        relations: [{ relationName: 'InventTable' }],
      },
      { name: 'Group', table: 'ContosoGroup', joinSource: 'Rent', linkType: 'OuterJoin', useRelations: true },
    ];
    const bridge = {
      isReady: true,
      metadataAvailable: true,
      readDataEntity: async () => ({ name: 'ContosoRentEntity', isPublic: true, dataSources, fields: [] }),
    } as unknown as BridgeClient;
    expect((await tryBridgeDataEntity(bridge, 'ContosoRentEntity'))!.content[0].text).toContain(
      `
Data Sources (4):
  Rent (ContosoRentTable)
    Line (ContosoRentLine, inner join): Rent.RentId = Line.RentIdRef, Rent.Version = Line.RentVersion
      Item (InventTable, outer join): table relation InventTable
    Group (ContosoGroup, outer join): table relation
`,
    );
  });
});

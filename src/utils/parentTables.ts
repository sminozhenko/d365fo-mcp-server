/**
 * The tables a table extends (table inheritance: `AgreementLineQuantityCommitment` extends
 * `AgreementLine`), nearest first. X++ reads their fields through the child.
 *
 * The symbol row of a table holds no parent, so `inheritanceAncestors` finds none for a
 * table. The XML copy that the index keeps (object_source) has it.
 */

import { readStoredObjectXml } from './indexedXmlLookup.js';
import { lookupSymbolNocase, type DbLike } from './symbolLookup.js';

export interface ParentTables {
  tables: string[];
  /** A parent the XML names and the index does not hold: what it declares is unknown. */
  notIndexed?: string;
}

/** No parents when the table extends none, and when the index keeps no copy of its XML. */
export function parentTablesOf(db: DbLike, tableName: string): ParentTables {
  const tables: string[] = [];
  const seen = new Set<string>();
  let table = lookupSymbolNocase(db, tableName, ['table']);
  while (table && !seen.has(table.name)) {
    seen.add(table.name);
    const xml = readStoredObjectXml(db, 'table', table.name, table.model ?? '')?.xml ?? '';
    const parentName = /<Extends>\s*(\w+)\s*<\/Extends>/.exec(xml)?.[1];
    if (!parentName) break;
    table = lookupSymbolNocase(db, parentName, ['table']);
    if (!table) return { tables, notIndexed: parentName };
    if (!seen.has(table.name)) tables.push(table.name);
  }
  return { tables };
}

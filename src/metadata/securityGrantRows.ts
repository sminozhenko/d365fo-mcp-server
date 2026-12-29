/**
 * What a duty or a role grants, as rows of the symbol index: which privileges, duties and
 * roles it names, and in which table each kind of grant is stored. What a re-index clears is
 * in DETAIL_TABLES (objectRows.ts).
 *
 * security_grants is made for every kind of grant. For now it holds the kinds that no
 * released version stored (role → privilege, role → role). Duty → privilege and role → duty
 * stay in the tables that older versions read and write too.
 */

import type Database from '../database/sqlite.js';
import { NAME } from './referenceTables.js';

export type SecurityKind = 'privilege' | 'duty' | 'role';

export interface SecurityGrant {
  fromType: SecurityKind;
  /** The duty or role that has the grant; for an extension, the object it extends. */
  from: string;
  toType: SecurityKind;
  to: string;
  /** The extension that adds the grant; null when the duty or role itself has it. */
  extension: string | null;
}

/** The lists of names a parsed duty or role has, and what each one names. */
const GRANT_LISTS: ReadonlyArray<{ holder: SecurityKind; list: string; toType: SecurityKind }> = [
  { holder: 'duty', list: 'privileges', toType: 'privilege' },
  { holder: 'role', list: 'duties', toType: 'duty' },
  { holder: 'role', list: 'privileges', toType: 'privilege' },
  { holder: 'role', list: 'subRoles', toType: 'role' },
];

/** The grants in the parsed file of a duty, a role or an extension of one. */
export function grantsOf(type: string, name: string, data: any): SecurityGrant[] {
  const holder = type.startsWith('security-duty') ? 'duty' : 'role';
  const isExtension = type.endsWith('-extension');
  return GRANT_LISTS.filter(l => l.holder === holder).flatMap(({ list, toType }) =>
    (Array.isArray(data[list]) ? (data[list] as string[]) : []).map(to => ({
      fromType: holder,
      from: isExtension ? data.baseObjectName : name,
      toType,
      to,
      extension: isExtension ? name : null,
    })),
  );
}

export interface GrantStore {
  table: string;
  fromColumn: string;
  toColumn: string;
  /** SQL condition for the rows of these types: a role, a duty and a privilege can share a name. */
  ofTypes: string;
}

/** Where the grants from one kind of object to another are stored. */
export function grantStore(fromType: SecurityKind, toType: SecurityKind): GrantStore {
  if (fromType === 'duty' && toType === 'privilege') {
    return { table: 'security_duty_privileges', fromColumn: 'duty_name', toColumn: 'privilege_name', ofTypes: 'TRUE' };
  }
  if (fromType === 'role' && toType === 'duty') {
    return { table: 'security_role_duties', fromColumn: 'role_name', toColumn: 'duty_name', ofTypes: 'TRUE' };
  }
  return {
    table: 'security_grants',
    fromColumn: 'from_name',
    toColumn: 'to_name',
    ofTypes: `from_type = '${fromType}' AND to_type = '${toType}'`,
  };
}

/** The statement that stores a grant, and its parameters. */
export function insertGrant(grant: SecurityGrant, model: string): [sql: string, ...params: unknown[]] {
  const { table, fromColumn, toColumn } = grantStore(grant.fromType, grant.toType);
  const types = table === 'security_grants' ? { from_type: grant.fromType, to_type: grant.toType } : {};
  const row = { [fromColumn]: grant.from, [toColumn]: grant.to, model, extension_name: grant.extension, ...types };
  const columns = Object.keys(row);
  return [
    `INSERT OR IGNORE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    ...Object.values(row),
  ];
}

/**
 * Create security_grants. Call it after `symbols` exists.
 *
 * Versions up to 1.28 write the same index file but do not know this table. The triggers
 * remove a role's grants when its symbol is deleted or written again, so that what such a
 * version re-indexes or deletes leaves no grants behind that no longer exist. A role's symbol
 * must therefore be written before its grants. Both events are needed: INSERT OR REPLACE
 * fires no delete trigger unless recursive_triggers is on.
 *
 * Not in REFERENCE_TABLES: an upgrade can replace those tables, which triggers do not survive.
 */
export function createSecurityGrants(db: Database): void {
  const removeWith = (type: string, own: (symbol: string) => string) =>
    [
      ['DELETE', 'old'],
      ['INSERT', 'new'],
    ]
      .map(
        ([event, symbol]) => `
    CREATE TRIGGER IF NOT EXISTS grants_${type.replace(/-/g, '_')}_${event.toLowerCase()}
      AFTER ${event} ON symbols WHEN ${symbol}.type = '${type}' BEGIN
      DELETE FROM security_grants WHERE from_type = 'role' AND ${own(symbol)} AND model = ${symbol}.model;
    END;`,
      )
      .join('');
  db.exec(`
    CREATE TABLE IF NOT EXISTS security_grants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_type TEXT NOT NULL,
      from_name ${NAME} NOT NULL,
      to_type TEXT NOT NULL,
      to_name ${NAME} NOT NULL,
      model TEXT NOT NULL,
      extension_name ${NAME}
    );
    CREATE INDEX IF NOT EXISTS idx_sg_from ON security_grants(from_name, from_type);
    CREATE INDEX IF NOT EXISTS idx_sg_to ON security_grants(to_name, to_type);
    CREATE INDEX IF NOT EXISTS idx_sg_model ON security_grants(model);
    CREATE INDEX IF NOT EXISTS idx_sg_extension ON security_grants(extension_name);
    ${removeWith('security-role', symbol => `from_name = ${symbol}.name AND extension_name IS NULL`)}
    ${removeWith('security-role-extension', symbol => `extension_name = ${symbol}.name`)}
  `);
}

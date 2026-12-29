/**
 * Keeps a server from using a symbol index that has a change it does not know.
 *
 * Servers of different versions can open the same index file. The file therefore stores the
 * names of the breaking changes made to it, one row each in `_index_meta`, and a server
 * refuses a file with a name that is not in its own list. Names and not a number: pull
 * requests are merged in any order, and a fork can have changes that upstream does not have.
 *
 * The upgrade steps (schemaUpgrades.ts) do not use the names; they look at the tables.
 */

import Database from '../database/sqlite.js';

/**
 * Add a line for a change that gives servers without it wrong answers: a table or column that
 * they read is removed or renamed, or its values get another meaning. A new table, column or
 * object kind is no such change. Never remove or rename a line: files keep the names. On a
 * merge conflict keep the lines of both sides, in any order.
 */
export const BREAKING_INDEX_CHANGES: readonly string[] = ['security-grants-one-table'];

const KEY_PREFIX = 'index-change:';

/** The index has a breaking change that this server does not know. */
export class UnknownIndexChangeError extends Error {
  constructor(
    readonly unknown: string[],
    file: string,
  ) {
    super(
      `The symbol index ${file} has a change that this version of the server does not know ` +
        `(${unknown.join(', ')}). This server changed nothing. Update this server, or give it an index of its own (DB_PATH).`,
    );
    this.name = 'UnknownIndexChangeError';
  }
}

function storedChanges(db: Database): string[] {
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_index_meta'`).get()) return [];
  const rows = db
    .prepare('SELECT key FROM _index_meta WHERE substr(key, 1, ?) = ? ORDER BY key')
    .all(KEY_PREFIX.length, KEY_PREFIX) as { key: string }[];
  return rows.map(r => r.key.slice(KEY_PREFIX.length));
}

const unknownOf = (stored: string[]): string[] => stored.filter(name => !BREAKING_INDEX_CHANGES.includes(name));

/**
 * The changes in this file that this server does not know. Reads through a read-only
 * connection: closing a normal one can write a leftover WAL into the file. Empty as well when
 * the file is missing, locked or damaged: opening it the normal way deals with that.
 */
export function unknownIndexChanges(dbPath: string): string[] {
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true });
    return unknownOf(storedChanges(db));
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

/** Throws when the file has a change that this server does not know. */
export function refuseUnknownIndexChanges(dbPath: string): void {
  const unknown = unknownIndexChanges(dbPath);
  if (unknown.length > 0) throw new UnknownIndexChangeError(unknown, dbPath);
}

/**
 * Store the names of this server's changes in the file. Call it before the upgrade steps: if
 * one is interrupted, servers that do not know the change already refuse the file. Checks
 * again under the write lock, because another server may have changed the file since.
 */
export function recordIndexChanges(db: Database): void {
  const missing = (stored: string[]) => BREAKING_INDEX_CHANGES.filter(name => !stored.includes(name));
  const stored = storedChanges(db);
  if (missing(stored).length === 0 && unknownOf(stored).length === 0) return;

  db.transaction(
    () => {
      const current = storedChanges(db);
      const unknown = unknownOf(current);
      if (unknown.length > 0) throw new UnknownIndexChangeError(unknown, db.name);
      db.exec('CREATE TABLE IF NOT EXISTS _index_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      const add = db.prepare('INSERT INTO _index_meta (key, value) VALUES (?, ?)');
      for (const name of missing(current)) add.run(KEY_PREFIX + name, new Date().toISOString());
    },
    { immediate: true },
  )();
}

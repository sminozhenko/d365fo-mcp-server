/**
 * System enums: enums X++ uses without an AxEnum file, such as SelectionField or FormViewOption.
 *
 * The platform defines them in two of its DLLs, so the index takes them from there, for the platform
 * version it was built for. They get into the index in the same two ways as an object:
 *
 *   full build:  extract-metadata writes them to a JSON file, build-database loads that file
 *   incremental: the start-up pass compares the DLLs with the ones last read, and reads them again
 *                when they changed (a platform update) or were never read (an older index)
 *
 * Both store through `storeSystemEnums`. A server without the DLLs (Azure) uses what the build stored,
 * and with nothing stored the built-in lists of knowledge/kernelEnums.ts.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { XppSymbolIndex } from './symbolIndex.js';
import { readPublicEnums } from './dotnetEnumReader.js';
import { getFallbackSystemEnum, getKernelEnum } from '../knowledge/kernelEnums.js';

type Db = XppSymbolIndex['db'];
/** What a lookup needs, so that the readers' narrower database types fit too. */
interface ReadableDb {
  prepare(sql: string): { get(...params: unknown[]): unknown };
}

const DLLS = ['Microsoft.Dynamics.AX.Xpp.Support.dll', 'Microsoft.Dynamics.AX.Data.Core.dll'];
/** X++ code sees the types of these namespaces without a `using`. */
const XPP_NAMESPACES = new Set(['Dynamics.AX.Application', 'Microsoft.Dynamics.Ax.Xpp']);
/** The X++ primitive type, which the platform implements as an enum. */
const NOT_ENUMS = new Set(['boolean']);
/** Part of the fingerprint: raise it when this file reads or stores the enums differently. */
const FORMAT = 1;
const SOURCE_META = 'system_enums_source';
/** Inside a Microsoft model's folder, so that the blob upload and download carry it along. */
const EXTRACTED_FILE = ['ApplicationPlatform', 'system-enums.json'];

export interface SystemEnum {
  name: string;
  values: string[];
}

export interface SystemEnumSet {
  /** Identifies the DLLs the enums came from. */
  source: string;
  enums: SystemEnum[];
}

/** Size and date of the DLLs, or null when one is missing: half of the enums is not a usable answer. */
function sourceOf(packagesRoot: string): string | null {
  try {
    const parts = DLLS.map(dll => {
      const stat = fs.statSync(path.join(packagesRoot, 'bin', dll));
      return `${dll}:${stat.size}:${stat.mtimeMs}`;
    });
    return [`v${FORMAT}`, ...parts].join('|');
  } catch {
    return null;
  }
}

function readEnums(packagesRoot: string): SystemEnum[] {
  const byName = new Map<string, SystemEnum>();
  for (const dll of DLLS) {
    for (const e of readPublicEnums(fs.readFileSync(path.join(packagesRoot, 'bin', dll)))) {
      const key = e.name.toLowerCase();
      if (!XPP_NAMESPACES.has(e.namespace) || NOT_ENUMS.has(key)) continue;
      // Ten names exist in both namespaces: accept the values of either.
      const known = byName.get(key);
      if (known) known.values = [...new Set([...known.values, ...e.values])];
      else byName.set(key, { name: e.name, values: e.values });
    }
  }
  if (byName.size === 0) throw new Error('no system enums in the platform DLLs');
  return [...byName.values()];
}

/** The enums from the first root that holds the DLLs, or null. Throws when they cannot be read. */
export function readSystemEnums(packagesRoots: string[]): SystemEnumSet | null {
  for (const root of packagesRoots) {
    const source = sourceOf(root);
    if (source) return { source, enums: readEnums(root) };
  }
  return null;
}

/** Replace the stored enums. The one place that writes them. */
export function storeSystemEnums(db: Db, set: SystemEnumSet): void {
  db.transaction(() => {
    db.prepare('DELETE FROM system_enums').run();
    const insert = db.prepare('INSERT INTO system_enums (name, value_names) VALUES (?, ?)');
    for (const e of set.enums) insert.run(e.name, JSON.stringify(e.values));
    db.prepare('INSERT OR REPLACE INTO _index_meta (key, value) VALUES (?, ?)').run(SOURCE_META, set.source);
  })();
}

/** Incremental: read the DLLs when they are not the ones last read. Returns the number of enums stored, or null. */
export function refreshSystemEnums(db: Db, packagesRoots: string[]): number | null {
  const root = packagesRoots.find(r => sourceOf(r) !== null);
  if (!root) return null;
  const stored = db.prepare('SELECT value FROM _index_meta WHERE key = ?').get(SOURCE_META) as
    | { value: string }
    | undefined;
  if (stored?.value === sourceOf(root)) return null;
  const set = readSystemEnums([root]);
  if (!set) return null;
  storeSystemEnums(db, set);
  return set.enums.length;
}

/** Full build, first half: write the enums next to the extracted metadata. Returns their number, or null. */
export function extractSystemEnums(packagesRoots: string[], metadataPath: string): number | null {
  const set = readSystemEnums(packagesRoots);
  if (!set) return null;
  const file = path.join(metadataPath, ...EXTRACTED_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(set, null, 2));
  return set.enums.length;
}

/** Full build, second half: load what `extractSystemEnums` wrote. Null when there is no such file. */
export function loadExtractedSystemEnums(db: Db, metadataPath: string): number | null {
  const file = path.join(metadataPath, ...EXTRACTED_FILE);
  if (!fs.existsSync(file)) return null;
  const set = JSON.parse(fs.readFileSync(file, 'utf-8')) as SystemEnumSet;
  storeSystemEnums(db, set);
  return set.enums.length;
}

export interface FoundSystemEnum extends SystemEnum {
  /** The values are those of the installed platform version. False: from a built-in list, so one may be missing. */
  installed: boolean;
}

/**
 * The system enum of this name (any case), or null. The index answers when it holds the platform's
 * enums; without them the built-in lists do.
 */
export function findSystemEnum(db: ReadableDb, name: string): FoundSystemEnum | null {
  let hasEnums = false;
  try {
    const row = db.prepare('SELECT name, value_names FROM system_enums WHERE name = ?').get(name.trim()) as
      | { name: string; value_names: string }
      | undefined;
    if (row) return { name: row.name, values: JSON.parse(row.value_names) as string[], installed: true };
    hasEnums = db.prepare('SELECT 1 FROM system_enums LIMIT 1').get() !== undefined;
  } catch {
    // An index opened read-only by a newer server has no such table.
  }
  const builtIn = (hasEnums ? undefined : getFallbackSystemEnum(name)) ?? getKernelEnum(name);
  return builtIn ? { name: builtIn.name, values: builtIn.values ?? [], installed: false } : null;
}

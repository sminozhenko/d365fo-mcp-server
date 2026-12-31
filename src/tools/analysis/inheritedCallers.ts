/**
 * Where the calls of a method are recorded when its owner does not declare it.
 *
 * DYNAMICSXREFDB stores a call under the type that declares the method, never under the type
 * of the variable: the nearest parent table or class, else "/Tables/Common" for a table, map,
 * view or data entity. "/Tables/InventTransOrigin/Methods/insert" does not exist, while
 * "/Tables/Common/Methods/insert" has 15,098 references on a live database. The rows do not
 * say which table was meant, so the answer is "not known", with the place and the number.
 */
import { recordBridgeFailure } from '../../bridge/bridgeFailure.js';
import { XREF_ROW_CAP } from '../../bridge/bridgeAdapter.js';
import { findDeclaringAncestor } from '../../utils/inheritanceChain.js';
import { readIndexedXml } from '../../utils/indexedXmlLookup.js';
import { lookupSymbolsNocase, type DbLike } from '../../utils/symbolLookup.js';
import type { XrefSource } from '../../xref/xrefSource.js';
import { inheritanceParent } from '../sdlc/udeProjectSync.js';

/** Index types whose undeclared methods are recorded under Common; a data entity is a 'view'. */
const COMMON_TYPES = ['table', 'map', 'view'];
const COMMON_CONTAINERS = ['Tables', 'Maps', 'Views', 'DataEntityViews'];

/** Longer than any real chain of tables: bounds a cycle in broken metadata. */
const MAX_PARENTS = 12;

export interface InheritedCallers {
  /** Replaces the "Total: 0" line; its wording makes `searched` false (referencesHeaderFacts). */
  headline: string;
  body: string;
  facts: { recordedUnder: string; recordedUnderTotal?: number };
}

interface RecordedPlace {
  /** The type that declares the method. */
  type: string;
  path: string;
  /** What is not certain about the place, as a sentence. */
  caveat?: string;
}

/** Owner and method of "/Tables/X/Methods/m", or null for any other path. */
export function methodOfPath(aotPath: string): { container: string; owner: string; method: string } | null {
  const m = /^\/(\w+)\/([^/]+)\/Methods\/([^/]+)$/i.exec(aotPath);
  return m ? { container: m[1], owner: m[2], method: m[3] } : null;
}

function declares(db: DbLike, owner: string, method: string): boolean {
  return (
    db
      .prepare(
        `SELECT 1 AS x FROM symbols WHERE type = 'method' AND parent_name = ? AND name = ? COLLATE NOCASE LIMIT 1`,
      )
      .get(owner, method) !== undefined
  );
}

/**
 * The nearest parent table that declares the method. The parents come from the tables' XML:
 * the index has no parent for a table. `complete` is false when the chain could not be read.
 */
async function declaringParentTable(
  db: DbLike,
  table: string,
  method: string,
): Promise<{ parent?: string; complete: boolean }> {
  const seen = new Set([table.toLowerCase()]);
  let current = table;
  while (seen.size <= MAX_PARENTS) {
    const found = await readIndexedXml(db, current, ['table']).catch(() => null);
    if (!found) return { complete: false };
    const next = inheritanceParent(found.xml);
    if (!next) return { complete: true };
    if (seen.has(next.toLowerCase())) return { complete: false };
    seen.add(next.toLowerCase());
    current = lookupSymbolsNocase(db, next, { types: ['table'], limit: 1 })[0]?.name ?? next;
    if (declares(db, current, method)) return { parent: current, complete: true };
  }
  return { complete: false };
}

/** Where the calls are recorded, or null when that is the owner itself or no other place is known. */
async function recordedPlace(
  db: DbLike,
  owner: string,
  method: string,
  container: string | undefined,
): Promise<RecordedPlace | null> {
  if (/^common$/i.test(owner)) return null;
  const common = { type: 'Common', path: `/Tables/Common/Methods/${method}` };
  const hits = lookupSymbolsNocase(db, owner, { limit: 10 });
  if (hits.length === 0) {
    if (container && !COMMON_CONTAINERS.some(c => c.toLowerCase() === container.toLowerCase())) return null;
    return {
      ...common,
      caveat:
        `The symbol index does not have \`${owner}\`. If \`${owner}\` is a table, map, view or data entity ` +
        `that declares \`${method}\`, 0 is the count of its direct calls; if it has a parent table that does, ask for that one.`,
    };
  }
  const wanted = (type: string) => {
    if (!container) return true;
    return /^classes$/i.test(container)
      ? type === 'class'
      : /^tables$/i.test(container)
        ? type === 'table'
        : type !== 'class';
  };
  const usable = hits.filter(h => wanted(h.type));
  if (usable.some(h => declares(db, h.name, method))) return null;

  const row = usable.find(h => COMMON_TYPES.includes(h.type));
  if (row) {
    if (row.type !== 'table') return common;
    const { parent, complete } = await declaringParentTable(db, row.name, method);
    if (parent) return { type: parent, path: `/Tables/${parent}/Methods/${method}` };
    return complete
      ? common
      : {
          ...common,
          caveat:
            `The file of \`${row.name}\` or of a parent table could not be read: ` +
            `a parent table that declares \`${method}\` is not ruled out.`,
        };
  }
  const cls = usable.find(h => h.type === 'class');
  const ancestor = cls && findDeclaringAncestor(db, cls.name, method);
  return ancestor ? { type: ancestor, path: `/Classes/${ancestor}/Methods/${method}` } : null;
}

/** References to one path: the exact number or a lower bound, or null when the lookup failed. */
async function countReferences(xref: XrefSource, target: string): Promise<{ total: number; atLeast: boolean } | null> {
  try {
    const r = await xref.findReferences(target);
    if (!r || r.error) return null;
    const rows = r.references?.length ?? 0;
    return typeof r.total === 'number'
      ? { total: r.total, atLeast: r.totalCapped === true }
      : { total: rows, atLeast: rows >= XREF_ROW_CAP };
  } catch (e) {
    recordBridgeFailure(`findReferences(${target})`, e);
    return null;
  }
}

const OTHER_WRITES: Record<string, string> = {
  insert: '`insert_recordset`, `Query::insert_recordset`, SysDa inserts, `RecordInsertList` / `RecordSortedList`',
  update: '`update_recordset`, `Query::update_recordset`, SysDa updates',
  delete: '`delete_from`, `Query::delete_from`, SysDa deletes, delete actions',
};

/** The ways to write that a list of calls does not show, for the three write methods. */
function otherWrites(method: string): string {
  const m = method.toLowerCase();
  if (!Object.hasOwn(OTHER_WRITES, m)) return '';
  const write =
    m === 'delete'
      ? ''
      : '`write()` also inserts or updates; its calls are recorded under `write`, not included here.\n';
  return `${write}Never recorded as calls of \`${method}\`: ${OTHER_WRITES[m]}, changes a user makes in a form.\n\n`;
}

/**
 * The answer for "owner.method" when the owner's own path has no references, or null when
 * that zero stands: the owner declares the method, or the other place has no references either.
 */
export async function inheritedCallers(
  xref: XrefSource,
  db: DbLike,
  owner: string,
  method: string,
  container?: string,
): Promise<InheritedCallers | null> {
  let place: RecordedPlace | null;
  try {
    place = await recordedPlace(db, owner, method, container);
  } catch {
    return null; // no usable index: the answer stays as it was
  }
  if (!place) return null;
  const count = await countReferences(xref, place.path);
  if (count?.total === 0) return null;

  const headline = `**Result:** not known for \`${owner}\` — this is NOT a count of zero`;
  const undeclared = place.caveat?.startsWith('The symbol index')
    ? `Nothing is recorded for \`${owner}\` itself. Calls of a method that a type does not declare`
    : `\`${owner}\` does not declare \`${method}\`. Calls of it, \`super()\` and \`next\` included,`;
  const caveat = place.caveat ? `${place.caveat}\n\n` : '';
  if (!count) {
    return {
      headline,
      body: `${undeclared} are recorded under \`${place.path}\`, which could not be read. Try again.\n\n${caveat}`,
      facts: { recordedUnder: place.path },
    };
  }
  const number = `${count.atLeast ? 'at least ' : ''}${count.total}`;
  const isCommon = place.type === 'Common';
  const isClass = place.path.startsWith('/Classes/');
  const shared = isCommon
    ? 'all tables, maps, views and data entities'
    : `\`${place.type}\` and all types that extend it`;
  const next = isCommon
    ? `\`find_references\` on \`${owner}\` with referencedFrom "code" lists the code that declares or uses it; ` +
      `the callers are usually among it, except code that works through a map, a data entity or a \`Common\` variable. ` +
      `For a heavily used object that list is only a sample.`
    : `\`find_references\` on \`${place.type}.${method}\` lists these calls.`;
  return {
    headline,
    body:
      `${undeclared} are recorded under \`${place.path}\`: ${number} for ${shared} together, ` +
      `not separable by object.\n\n${caveat}${isClass ? '' : otherWrites(method)}**Next step:** ${next}\n`,
    facts: { recordedUnder: place.path, recordedUnderTotal: count.total },
  };
}

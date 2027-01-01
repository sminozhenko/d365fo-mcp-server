/**
 * Where the calls of a method are recorded when its owner does not declare it.
 *
 * DYNAMICSXREFDB stores a call under the type that declares the method: the nearest parent
 * table or class, else "/Tables/Common" for a table, map, view or data entity. Nothing calls
 * "/Tables/InventTransOrigin/Methods/insert", while "/Tables/Common/Methods/insert" has 15,098
 * references on a live database. The rows do not say which table was meant, so the answer is
 * "not known", with the place and the number.
 */
import { recordBridgeFailure } from '../../bridge/bridgeFailure.js';
import { XREF_ROW_CAP } from '../../bridge/bridgeAdapter.js';
import { declaresMember, findDeclaringAncestor } from '../../utils/inheritanceChain.js';
import { readIndexedXml } from '../../utils/indexedXmlLookup.js';
import { inheritanceParent } from '../../utils/parentTables.js';
import { lookupSymbolNocase, type DbLike } from '../../utils/symbolLookup.js';
import type { XrefSource } from '../../xref/xrefSource.js';

/** Index type of the owner per container of the xref database; a data entity is a 'view'. */
const OWNER_TYPES: Record<string, string> = {
  tables: 'table',
  maps: 'map',
  views: 'view',
  dataentityviews: 'view',
  classes: 'class',
};

/** Longer than any real chain of tables: bounds a cycle in broken metadata. */
const MAX_PARENTS = 12;

/** The method asked for. */
export interface MethodTarget {
  owner: string;
  method: string;
  /** From an AOT path: "Tables", "Classes", … */
  container?: string;
  /** No targetType was given, so the name can be that of a field as well. */
  maybeField?: boolean;
}

export interface InheritedCallers {
  /** Replaces the "Total: 0" line; its wording makes `searched` false (referencesHeaderFacts). */
  headline: string;
  body: string;
  facts: { recordedUnder: string; recordedUnderTotal?: number; recordedUnderTotalIsLowerBound?: true };
}

interface RecordedPlace {
  /** The type that declares the method, or Common when no parent is known to. */
  type: string;
  container: 'Tables' | 'Classes';
  ownerIndexed: boolean;
  /** What is not certain about the place, as a sentence. */
  caveat?: string;
}

/** Owner and method of "/Tables/X/Methods/m", or null for any other path. */
export function methodOfPath(aotPath: string): MethodTarget | null {
  const m = /^\/(\w+)\/([^/]+)\/Methods\/([^/]+)$/i.exec(aotPath);
  return m ? { container: m[1], owner: m[2], method: m[3] } : null;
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
    current = lookupSymbolNocase(db, next, ['table'])?.name ?? next;
    if (declaresMember(db, current, 'method', method)) return { parent: current, complete: true };
  }
  return { complete: false };
}

const COMMON = { type: 'Common', container: 'Tables', ownerIndexed: true } as const;

async function placeForTable(db: DbLike, table: string, method: string): Promise<RecordedPlace> {
  const { parent, complete } = await declaringParentTable(db, table, method);
  if (parent) return { ...COMMON, type: parent };
  if (complete) return COMMON;
  return {
    ...COMMON,
    caveat:
      `The file of \`${table}\` or of a parent table could not be read: ` +
      `a parent table that declares \`${method}\` is not ruled out.`,
  };
}

function placeForUnknownOwner(owner: string, method: string): RecordedPlace {
  return {
    ...COMMON,
    ownerIndexed: false,
    caveat:
      `The symbol index does not have \`${owner}\`. If \`${owner}\` is a table, map, view or data entity ` +
      `that declares \`${method}\`, 0 is the count of its direct calls; if it has a parent table that does, ask for that one.`,
  };
}

/** Where the calls are recorded, or null when that is the owner itself or no other place is known. */
async function recordedPlace(db: DbLike, target: MethodTarget): Promise<RecordedPlace | null> {
  const { owner, method, container, maybeField } = target;
  if (/^common$/i.test(owner)) return null;
  const only = container && OWNER_TYPES[container.toLowerCase()];
  if (container && !only) return null; // a form or query does not get its methods from Common

  const hit = lookupSymbolNocase(db, owner, only ? [only] : ['table', 'map', 'view', 'class']);
  if (!hit) {
    // Not in the index at all, or there as another kind of object, whose methods are elsewhere.
    return only === 'class' || lookupSymbolNocase(db, owner) ? null : placeForUnknownOwner(owner, method);
  }
  if (declaresMember(db, hit.name, 'method', method)) return null;
  if (maybeField && declaresMember(db, hit.name, 'field', method)) return null;

  if (hit.type === 'table') return placeForTable(db, hit.name, method);
  if (hit.type !== 'class') return COMMON;
  const ancestor = findDeclaringAncestor(db, hit.name, method);
  return ancestor ? { type: ancestor, container: 'Classes', ownerIndexed: true } : null;
}

/** References to one path: the exact number or a lower bound, or null when the lookup failed. */
async function countReferences(xref: XrefSource, path: string): Promise<{ total: number; atLeast: boolean } | null> {
  try {
    const r = await xref.findReferences(path);
    if (!r || r.error) return null;
    const rows = r.references?.length ?? 0;
    return typeof r.total === 'number'
      ? { total: r.total, atLeast: r.totalCapped === true }
      : { total: rows, atLeast: rows >= XREF_ROW_CAP };
  } catch (e) {
    recordBridgeFailure(`findReferences(${path})`, e);
    return null;
  }
}

/** Per write method: other methods that do the same, and statements that are no call of it. */
const OTHER_WRITES: Record<string, { methods: string; notCalls: string }> = {
  insert: {
    methods: '`write()` and `doInsert()`',
    notCalls: '`insert_recordset`, `Query::insert_recordset`, SysDa inserts, `RecordInsertList` / `RecordSortedList`',
  },
  update: {
    methods: '`write()` and `doUpdate()`',
    notCalls: '`update_recordset`, `Query::update_recordset`, SysDa updates',
  },
  delete: { methods: '`doDelete()`', notCalls: '`delete_from`, `Query::delete_from`, SysDa deletes, delete actions' },
};

/** The ways to write that the references of a write method do not show; empty for other methods. */
function otherWrites(method: string): string {
  const key = method.toLowerCase();
  if (!Object.hasOwn(OTHER_WRITES, key)) return '';
  const { methods, notCalls } = OTHER_WRITES[key];
  return (
    `Not in this number: calls of ${methods}, recorded under their own names.\n` +
    `Never recorded as calls of \`${method}\`: ${notCalls}, changes a user makes in a form.\n\n`
  );
}

function nextStep(owner: string, method: string, place: RecordedPlace): string {
  if (place.type !== 'Common') return `\`find_references\` on \`${place.type}.${method}\` lists these references.`;
  return (
    `\`find_references\` on \`${owner}\` with referencedFrom "code" lists the code that declares or uses it, ` +
    `not which method that code calls: confirm a caller in its source. It can miss calls on \`this\` ` +
    `in the object's own methods, on a variable declared outside the method, and through a map, a data ` +
    `entity or \`Common\`; for a heavily used object it is only a sample.`
  );
}

/**
 * The answer for a method whose owner's own path has no references, or null when that zero
 * stands: the owner declares the method, or the other place has no references either.
 */
export async function inheritedCallers(
  xref: XrefSource,
  db: DbLike,
  target: MethodTarget,
): Promise<InheritedCallers | null> {
  const { owner, method } = target;
  let place: RecordedPlace | null;
  try {
    place = await recordedPlace(db, target);
  } catch {
    return null; // no usable index: the answer stays as it was
  }
  if (!place) return null;
  const recordedUnder = `/${place.container}/${place.type}/Methods/${method}`;
  const count = await countReferences(xref, recordedUnder);
  if (count?.total === 0) return null;

  const isClass = place.container === 'Classes';
  const headline = `**Result:** not known for \`${owner}\` — this is NOT a count of zero`;
  // `next` in an extension of a table is recorded under the table itself, in one of a class under the ancestor.
  const calls = place.ownerIndexed
    ? `\`${owner}\` does not declare \`${method}\`. Its calls, ${isClass ? '`super()` and `next`' : '`super()`'} included,`
    : `Nothing is recorded for \`${owner}\` itself. Calls of a method that a type does not declare`;
  const caveat = place.caveat ? `${place.caveat}\n\n` : '';
  if (!count) {
    return {
      headline,
      body: `${calls} are recorded under \`${recordedUnder}\`, which could not be read. Try again.\n\n${caveat}`,
      facts: { recordedUnder },
    };
  }
  const shared =
    place.type === 'Common'
      ? 'all tables, maps, views and data entities'
      : `\`${place.type}\` and all types that extend it`;
  const number = `${count.atLeast ? 'at least ' : ''}${count.total} reference(s)`;
  return {
    headline,
    body:
      `${calls} are recorded under \`${recordedUnder}\`: ${number} for ${shared} together, not separable by object.\n\n` +
      `${caveat}${isClass ? '' : otherWrites(method)}**Next step:** ${nextStep(owner, method, place)}\n`,
    facts: {
      recordedUnder,
      recordedUnderTotal: count.total,
      ...(count.atLeast ? { recordedUnderTotalIsLowerBound: true as const } : {}),
    },
  };
}

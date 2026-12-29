/**
 * What the index stores as the signature of a table field: its EDT or enum, or the bare base
 * type ("Int64") when the field has neither.
 */

import { isKernelEdt } from '../knowledge/kernelEdts.js';
import { type AxFieldBaseType, normalizeFieldBaseType } from './axFieldTypes.js';
import { type DbLike, lookupSymbolsNocase } from './symbolLookup.js';

export function hasSymbol(db: DbLike, name: string, type: string): boolean {
  try {
    return lookupSymbolsNocase(db, name, { types: [type], limit: 1 }).length > 0;
  } catch {
    return false;
  }
}

/** The base type a field signature states, or undefined when it names an EDT or enum. */
export function indexedFieldBaseType(db: DbLike, signature: string): AxFieldBaseType | undefined {
  const base = normalizeFieldBaseType(signature);
  if (!base) return undefined;
  return hasSymbol(db, signature, 'edt') || hasSymbol(db, signature, 'enum') || isKernelEdt(signature)
    ? undefined
    : base;
}

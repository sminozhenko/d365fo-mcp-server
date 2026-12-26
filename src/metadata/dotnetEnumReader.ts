/**
 * Reads the public enums of a .NET assembly from its bytes, without .NET, so it also works in the
 * Linux pipeline that builds the index for Azure.
 *
 * Only the metadata tables up to Field are read (ECMA-335, partition II, 22 and 24): an enum is a
 * type that extends System.Enum, and its values are its literal fields.
 */

export interface DotnetEnum {
  namespace: string;
  name: string;
  values: string[];
}

/** Table numbers, ECMA-335 II.22. */
const T = {
  TypeRef: 1,
  TypeDef: 2,
  FieldPtr: 3,
  Field: 4,
  MethodPtr: 5,
  Method: 6,
  ModuleRef: 0x1a,
  TypeSpec: 0x1b,
  AssemblyRef: 0x23,
};
const VISIBILITY_MASK = 0x7;
const PUBLIC = 0x1;
const LITERAL = 0x40;

/** Throws when the bytes are not a .NET assembly this reader understands. */
export function readPublicEnums(dll: Buffer): DotnetEnum[] {
  const u16 = (at: number) => dll.readUInt16LE(at);
  const u32 = (at: number) => dll.readUInt32LE(at);
  const textAt = (at: number) => dll.toString('utf8', at, dll.indexOf(0, at));

  // PE header → section table → CLI header → metadata root
  const pe = u32(0x3c);
  if (dll.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('not a PE file');
  const optional = pe + 24;
  const sectionTable = optional + u16(pe + 20);
  const offsetOf = (rva: number): number => {
    for (let i = 0, at = sectionTable; i < u16(pe + 6); i++, at += 40) {
      const start = u32(at + 12);
      if (rva >= start && rva < start + Math.max(u32(at + 8), u32(at + 16))) return rva - start + u32(at + 20);
    }
    throw new Error('no .NET metadata');
  };
  const directories = optional + (u16(optional) === 0x20b ? 112 : 96);
  const root = offsetOf(u32(offsetOf(u32(directories + 14 * 8)) + 8));

  const streams = new Map<string, number>();
  let at = root + 16 + u32(root + 12);
  const streamCount = u16(at + 2);
  at += 4;
  for (let i = 0; i < streamCount; i++) {
    const name = textAt(at + 8);
    streams.set(name, root + u32(at));
    at += 8 + ((name.length + 4) & ~3);
  }
  const tables = streams.get('#~');
  const strings = streams.get('#Strings');
  if (tables === undefined || strings === undefined) throw new Error('unsupported metadata layout');

  // Row counts, then the width of each kind of index
  const heapSizes = dll[tables + 6];
  const valid = dll.readBigUInt64LE(tables + 8);
  const rows = new Array<number>(64).fill(0);
  at = tables + 24;
  for (let i = 0; i < 64; i++) {
    if ((valid >> BigInt(i)) & 1n) {
      rows[i] = u32(at);
      at += 4;
    }
  }
  const stringIx = heapSizes & 1 ? 4 : 2;
  const guidIx = heapSizes & 2 ? 4 : 2;
  const blobIx = heapSizes & 4 ? 4 : 2;
  const indexInto = (table: number) => (rows[table] > 0xffff ? 4 : 2);
  const codedIndex = (tagBits: number, ...into: number[]) =>
    Math.max(...into.map(t => rows[t])) >= 1 << (16 - tagBits) ? 4 : 2;
  const scopeIx = codedIndex(2, 0, T.ModuleRef, T.AssemblyRef, T.TypeRef);
  const extendsIx = codedIndex(2, T.TypeDef, T.TypeRef, T.TypeSpec);
  const fieldList = rows[T.FieldPtr] ? T.FieldPtr : T.Field;
  const fieldIx = indexInto(fieldList);
  const methodIx = indexInto(rows[T.MethodPtr] ? T.MethodPtr : T.Method);

  const rowSize = [
    2 + stringIx + 3 * guidIx, // Module
    scopeIx + 2 * stringIx, // TypeRef
    4 + 2 * stringIx + extendsIx + fieldIx + methodIx, // TypeDef
    indexInto(T.Field), // FieldPtr
    2 + stringIx + blobIx, // Field
  ];
  const tableStart: number[] = [];
  for (let i = 0; i < rowSize.length; i++) {
    tableStart.push(at);
    at += rows[i] * rowSize[i];
  }
  const rowAt = (table: number, rowNumber: number) => tableStart[table] + (rowNumber - 1) * rowSize[table];
  const index = (from: number, width: number) => (width === 4 ? u32(from) : u16(from));
  const stringOf = (from: number) => textAt(strings + index(from, stringIx));

  const isEnumBase = (codedType: number): boolean => {
    if ((codedType & 3) !== 1) return false; // not a TypeRef
    const ref = rowAt(T.TypeRef, codedType >>> 2) + scopeIx;
    return stringOf(ref) === 'Enum' && stringOf(ref + stringIx) === 'System';
  };

  const enums: DotnetEnum[] = [];
  for (let type = 1; type <= rows[T.TypeDef]; type++) {
    const row = rowAt(T.TypeDef, type);
    const extendsAt = row + 4 + 2 * stringIx;
    if ((u32(row) & VISIBILITY_MASK) !== PUBLIC || !isEnumBase(index(extendsAt, extendsIx))) continue;
    // A type's fields run up to the first field of the next type.
    const firstField = index(extendsAt + extendsIx, fieldIx);
    const endField =
      type < rows[T.TypeDef] ? index(extendsAt + rowSize[T.TypeDef] + extendsIx, fieldIx) : rows[fieldList] + 1;
    const values: string[] = [];
    for (let f = firstField; f < endField; f++) {
      const field = rowAt(T.Field, rows[T.FieldPtr] ? index(rowAt(T.FieldPtr, f), rowSize[T.FieldPtr]) : f);
      if (u16(field) & LITERAL) values.push(stringOf(field + 2));
    }
    enums.push({ namespace: stringOf(row + 4 + stringIx), name: stringOf(row + 4), values });
  }
  return enums;
}

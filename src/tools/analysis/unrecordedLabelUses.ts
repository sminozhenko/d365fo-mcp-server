/**
 * Label uses the cross-reference database does not record.
 *
 * The compiler writes no label reference for a label inside `literalStr("@File:Id")`, nor
 * for a label string in an attribute (`[SysOperationLabel("@SYS70782")]`): the same method
 * can use one label twice, in `literalStr` and in `throw error(...)`, and only the second
 * is in DYNAMICSXREFDB. A where-used from that database alone therefore reported used
 * labels as unused and gave totals that were too low.
 *
 * The full source of every method is in the symbol index (`symbols.source`, attribute lines
 * included), so these uses are read from there: through the full-source FTS table when a
 * build filled it (index.methodSourceFts), else with a scan. Only the two forms above are
 * reported. Every other use is in the database already and would be counted twice.
 *
 * Not in the index: class declarations, so an attribute on the class itself is not found.
 */
import type { ReferencedFrom } from '../../bridge/bridgeAdapter.js';
import { applyModelScope, modelScopeNote, type ScopedList } from '../../utils/modelScope.js';
import { isCustomModel } from '../../utils/modelClassifier.js';
import { scanXpp } from '../../utils/xppLexer.js';
import { METHOD_SOURCE_FTS_TABLE } from '../../metadata/methodSourceFtsSetting.js';
import {
  normalizeLabelToken,
  renderLabelDiskScan,
  scanLabelReferencesOnDisk,
  shortLine,
  type LabelFileSource,
} from './labelDiskReferences.js';

export interface UnrecordedLabelUse {
  /** The class, table or form that owns the method; `Form.DataSource` for a data source method. */
  owner: string;
  method: string;
  model: string;
  /** The source line, trimmed. */
  line: string;
}

export interface UnrecordedLabelUses extends Pick<ScopedList<unknown>, 'hidden' | 'hiddenModels'> {
  uses: UnrecordedLabelUse[];
  /** false when the index holds no form code (built before form methods were indexed). */
  hasFormCode: boolean;
}

/** The two forms, as every reply names them. */
const FORMS = 'in literalStr() or in an attribute';

// The rows share the reply with those of the cross-reference database.
const MAX_ROWS = 50;
const MAX_ROW_CHARS = 5000;

/** The attribute blocks (`[...]`) in front of a method, as offsets into its masked source. */
function attributeRanges(masked: string, comments: Array<{ start: number; end: number }>): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let i = 0;
  while (i < masked.length) {
    const comment = comments.find(c => c.start === i);
    if (comment) {
      i = comment.end;
      continue;
    }
    if (/\s/.test(masked[i])) {
      i++;
      continue;
    }
    if (masked[i] !== '[') break;
    const start = i;
    let depth = 0;
    for (; i < masked.length; i++) {
      if (masked[i] === '[') depth++;
      else if (masked[i] === ']' && --depth === 0) break;
    }
    ranges.push([start, i]);
    i++;
  }
  return ranges;
}

/** The lines of a method that use the label in `literalStr()` or in an attribute. */
export function unrecordedLabelLines(source: string, target: string): string[] {
  const token = normalizeLabelToken(target).toLowerCase();
  if (!source.toLowerCase().includes(token)) return [];
  const { masked, spans } = scanXpp(source);
  const attributes = attributeRanges(
    masked,
    spans.filter(s => s.kind !== 'string'),
  );
  const lines: string[] = [];
  for (const span of spans) {
    if (span.kind !== 'string') continue;
    if (source.slice(span.start + (span.verbatim ? 2 : 1), span.end - 1).toLowerCase() !== token) continue;
    const inAttribute = attributes.some(([from, to]) => span.start > from && span.end <= to);
    if (!inAttribute && !/\bliteralStr\s*\(\s*$/i.test(masked.slice(0, span.start))) continue;
    const from = source.lastIndexOf('\n', span.start) + 1;
    const to = source.indexOf('\n', span.end);
    lines.push(shortLine(source.slice(from, to < 0 ? undefined : to)));
  }
  return lines;
}

interface SymbolIndexReader extends LabelFileSource {
  getReadDb?: () => any;
  getLabelFileIds?: (model?: string, labelFileId?: string) => Array<{ model: string }>;
}

/**
 * The models a scan has to read, or null for all of them. A label file of the custom models
 * is not used by standard code, and one model is read in milliseconds where all take seconds.
 */
function modelsToScan(index: SymbolIndexReader, token: string): string[] | null {
  const file = /^@([^:]+):/.exec(token)?.[1];
  if (!file) return null;
  try {
    const custom = index.getCustomModels?.() ?? [];
    const known = new Set(custom.map(m => m.toLowerCase()));
    const owners = index.getLabelFileIds?.(undefined, file) ?? [];
    return owners.length > 0 && owners.every(o => known.has(o.model.toLowerCase())) ? custom : null;
  } catch {
    return null;
  }
}

/** The uses, or null when the index could not be searched. `fullSource`: the FTS table is filled. */
export function findUnrecordedLabelUses(
  index: SymbolIndexReader | undefined,
  target: string,
  fullSource: boolean,
): UnrecordedLabelUses | null {
  const token = normalizeLabelToken(target);
  try {
    const db = index?.getReadDb?.();
    if (!db) return null;
    const columns =
      'SELECT s.name, s.parent_name, s.model, COALESCE(s.source, s.source_snippet) AS source FROM symbols s';
    const order = 'ORDER BY s.model, s.parent_name, s.name';
    let rows: Array<{ name: string; parent_name: string | null; model: string; source: string | null }>;
    if (fullSource) {
      rows = db
        .prepare(
          `${columns} WHERE s.id IN (SELECT rowid FROM ${METHOD_SOURCE_FTS_TABLE} WHERE ${METHOD_SOURCE_FTS_TABLE} MATCH ?)
           AND s.type IN ('method', 'form-method') ${order}`,
        )
        .all(`"${token.replace(/"/g, '')}"`);
    } else {
      const models = modelsToScan(index!, token);
      rows = db
        .prepare(
          `${columns} WHERE s.type IN ('method', 'form-method')${models ? ` AND s.model IN (${models.map(() => '?').join(', ')})` : ''}
           AND COALESCE(s.source, s.source_snippet) LIKE ? ESCAPE '\\' ${order}`,
        )
        .all(...(models ?? []), `%${token.replace(/[%_\\]/g, c => `\\${c}`)}%`);
    }
    const all = rows.flatMap(r =>
      unrecordedLabelLines(r.source ?? '', token).map(line => ({
        owner: r.parent_name ?? '',
        method: r.name,
        model: r.model,
        line,
      })),
    );
    const { kept, hidden, hiddenModels } = applyModelScope(all, u => u.model);
    // Custom models first: a list that is cut must not lose the caller's own code.
    const uses = [...kept.filter(u => isCustomModel(u.model)), ...kept.filter(u => !isCustomModel(u.model))];
    const hasFormCode = !!db.prepare("SELECT 1 AS x FROM symbols WHERE type = 'form-method' LIMIT 1").get();
    return { uses, hidden, hiddenModels, hasFormCode };
  } catch {
    return null;
  }
}

/** What the search could not see. */
function blindSpots(found: UnrecordedLabelUses): string {
  return found.hasFormCode
    ? 'attributes on a class itself and report designs'
    : 'attributes on a class itself, report designs and code in forms (rebuild the index to add it)';
}

/**
 * What a reply says about these uses: the section that lists them, or one line when there
 * are none, when only metadata was asked for, or when the index could not be searched.
 */
export function unrecordedLabelUsesText(
  found: UnrecordedLabelUses | null,
  referencedFrom: ReferencedFrom,
  limit: number,
): string {
  if (!found) {
    return (
      `\n> A label ${FORMS} is not in the cross-reference database, and the method source in the symbol index ` +
      'could not be searched for it.\n'
    );
  }
  const total = found.uses.length;
  const scopeNote = modelScopeNote(found);
  if (referencedFrom === 'metadata') {
    return total === 0
      ? ''
      : `\n> ${total} use(s) in X++ code, ${FORMS}, not listed (referencedFrom: metadata).\n${scopeNote}`;
  }
  if (total === 0) {
    return (
      `\n> No further use ${FORMS}, which the cross-reference database does not record. ` +
      `Not searched: ${blindSpots(found)}.\n${scopeNote}`
    );
  }
  const rows: string[] = [];
  let size = 0;
  for (const u of found.uses.slice(0, Math.min(limit, MAX_ROWS))) {
    const row = `- ${u.owner}.${u.method} [${u.model}]: \`${u.line.replace(/`/g, "'")}\``;
    size += row.length + 1;
    if (size > MAX_ROW_CHARS) break;
    rows.push(row);
  }
  return (
    `\n## Not in the cross-reference database (${rows.length < total ? `${rows.length} of ${total}` : total})\n\n` +
    `_Uses ${FORMS}, which the database does not record. Read from the method source in the symbol index. ` +
    `Not searched: ${blindSpots(found)}._\n\n${rows.join('\n')}\n${scopeNote}`
  );
}

/** Characters withUnrecordedUses adds at most, in the text or in structuredContent. */
export const UNRECORDED_TOTAL_CHARS = 150;

/**
 * The database's reply with these uses named under its total, which does not count them,
 * and as `unrecordedUses` in structuredContent.
 */
export function withUnrecordedUses<
  T extends { content: Array<{ type: string; text?: string }>; structuredContent?: any },
>(result: T, found: UnrecordedLabelUses | null, referencedFrom: ReferencedFrom): T {
  const total = found?.uses.length ?? 0;
  const [first, ...rest] = result.content;
  if (total === 0 || !first?.text) return result;
  const line = `**Not in the database:** ${total} more use(s), ${referencedFrom === 'metadata' ? 'not listed' : 'listed at the end'}`;
  return {
    ...result,
    content: [{ ...first, text: first.text.replace(/^\*\*Total:\*\*.*$/m, total => `${total}\n${line}`) }, ...rest],
    structuredContent: { ...result.structuredContent, unrecordedUses: total },
  };
}

/**
 * The reply when the database has no reference to the label: the uses it does not record,
 * else what the files of the custom models hold. A 0 is read as "this label can be
 * deleted", so those files are read before it is given.
 */
export async function labelAnswerWithoutDatabaseRows(
  index: SymbolIndexReader | undefined,
  target: string,
  found: UnrecordedLabelUses | null,
  options: { referencedFrom: ReferencedFrom; limit: number; readFiles: boolean; sourceLabel: string },
): Promise<string> {
  const { referencedFrom, limit, readFiles, sourceLabel } = options;
  const codeAsked = referencedFrom !== 'metadata';
  if (codeAsked && found && found.uses.length > 0) {
    return (
      `# References to label \`${target}\`\n\n**Total References Found:** ${found.uses.length}\n` +
      `_Source: method source in the symbol index (${sourceLabel} has none)_\n` +
      unrecordedLabelUsesText(found, referencedFrom, limit)
    );
  }
  const scan = codeAsked && readFiles ? await scanLabelReferencesOnDisk(target, index).catch(() => null) : null;
  const inScope = applyModelScope(scan?.hits ?? [], h => h.model);
  if (scan && inScope.kept.length > 0) {
    const why = `The database does not record a label ${FORMS}; these uses are from the files of the custom models.`;
    return (
      renderLabelDiskScan(target, { ...scan, hits: inScope.kept }, limit, why, true) +
      modelScopeNote(inScope) +
      (found ? '' : unrecordedLabelUsesText(found, referencedFrom, limit))
    );
  }
  const read =
    scan && scan.filesRead > 0 && inScope.hidden === 0
      ? `The files of the custom models have none either (${scan.filesRead} files${scan.truncated ? ', not all of them' : ''}). `
      : '';
  // The files hold what the index hides too: one note, not two.
  const rest = found && inScope.hidden > 0 ? { ...found, hidden: 0, hiddenModels: [] } : found;
  return (
    `# References to label \`${target}\`\n\n**Total References Found:** 0\n` +
    `_Source: ${sourceLabel}_\n\n` +
    `No references found. ${read}Verify the label id is written exactly as stored — ` +
    '`@WAX2194` (old format) or `@LabelFile:LabelId` (new format, e.g. `@ApplicationPlatform:AbortButtonText`). ' +
    'Use labels(action="search") to find the exact id from label text.\n' +
    unrecordedLabelUsesText(rest, referencedFrom, limit) +
    modelScopeNote(inScope)
  );
}

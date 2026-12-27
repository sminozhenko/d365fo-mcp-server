/**
 * The report designs that use a label, for find_references.
 *
 * The cross-reference database does not record a label in an expression of a report
 * design, so a label used only there looked unused. The index holds these uses in
 * label_uses (written from src/metadata/reportLabels.ts).
 */

import type { ReferencedFrom } from '../../bridge/bridgeAdapter.js';
import { isCustomModel } from '../../utils/modelClassifier.js';
import { applyModelScope, modelScopeNote, type ScopedList } from '../../utils/modelScope.js';
import { normalizeLabelToken } from './labelDiskReferences.js';

interface ReportUse {
  report: string;
  model: string;
  /** "Hidden (3), Value" */
  places: string;
}

export interface ReportDesignUses extends Pick<ScopedList<unknown>, 'hidden' | 'hiddenModels'> {
  uses: ReportUse[];
  /** Reports the index knows but whose design it has not read, or null when it cannot tell. */
  unread: number | null;
}

/** The rows share the reply with those of the cross-reference database. */
const MAX_ROW_CHARS = 5000;
/** Characters withReportTotal adds at most, in the text or in structuredContent. */
export const REPORT_TOTAL_CHARS = 150;

/** Null without a symbol index. */
export function findReportDesignUses(db: any, target: string): ReportDesignUses | null {
  if (!db) return null;
  try {
    const rows = db
      .prepare(
        `SELECT object_name AS report, model, place, uses FROM label_uses
         WHERE label = ? COLLATE NOCASE AND object_type = 'report' ORDER BY model, object_name, place`,
      )
      .all(normalizeLabelToken(target)) as Array<{ report: string; model: string; place: string; uses: number }>;
    const reports = new Map<string, ReportUse>();
    for (const r of rows) {
      const places = r.uses > 1 ? `${r.place} (${r.uses})` : r.place;
      const key = `${r.model}/${r.report}`;
      const known = reports.get(key);
      if (known) known.places += `, ${places}`;
      else reports.set(key, { report: r.report, model: r.model, places });
    }
    const { kept, hidden, hiddenModels } = applyModelScope([...reports.values()], u => u.model);
    const unread = db
      .prepare(
        `SELECT COUNT(*) AS n FROM symbols s WHERE s.type = 'report' AND NOT EXISTS (
           SELECT 1 FROM label_uses u
           WHERE u.object_type = 'report' AND u.object_name = s.name AND u.model = s.model)`,
      )
      .get() as { n: number };
    // Custom models first: a list that is cut must not lose the caller's own reports.
    const uses = [...kept.filter(u => isCustomModel(u.model)), ...kept.filter(u => !isCustomModel(u.model))];
    return { uses, hidden, hiddenModels, unread: unread.n };
  } catch {
    return { uses: [], hidden: 0, hiddenModels: [], unread: null }; // An index from before label_uses.
  }
}

/**
 * The section that lists the reports, and what could not be searched. `listedModels`: the
 * models whose reports the reply lists already.
 */
export function reportDesignText(
  found: ReportDesignUses | null,
  from: ReferencedFrom,
  limit: number,
  listedModels: string[] = [],
): string {
  if (!found || from === 'code') return ''; // A report design is metadata.
  const uses = found.uses.filter(u => !listedModels.includes(u.model));
  const total = uses.length;
  const shown: string[] = [];
  let size = 0;
  for (const u of uses.slice(0, limit)) {
    const row = `- ${u.report} [${u.model}]: ${u.places}`;
    size += row.length + 1;
    if (size > MAX_ROW_CHARS) break;
    shown.push(row);
  }
  const cut = size > MAX_ROW_CHARS ? '\n_The other reports do not fit in the reply._\n' : '';
  const list =
    total === 0
      ? ''
      : `\n## Report designs (${shown.length < total ? `${shown.length} of ${total}` : total})\n\n` +
        '_Labels in expressions, which the cross-reference database does not record. From the symbol index._\n\n' +
        `${shown.join('\n')}\n${cut}`;
  const unread =
    found.unread === 0
      ? ''
      : `\n> Labels in the design of ${found.unread ?? 'the'} report(s) were not searched: ` +
        'extract the metadata again and rebuild the index to add them.\n';
  return list + unread + modelScopeNote(found);
}

/**
 * The database's reply with the reports named under its total, which does not count them,
 * and as `reportDesigns` in structuredContent.
 */
export function withReportTotal<T extends { content: Array<{ type: string; text?: string }>; structuredContent?: any }>(
  result: T,
  found: ReportDesignUses | null,
  from: ReferencedFrom,
): T {
  const reports = from === 'code' ? 0 : (found?.uses.length ?? 0);
  const [first, ...rest] = result.content;
  if (reports === 0 || !first?.text) return result;
  const line = `**Not in the database:** the design of ${reports} report(s), listed at the end`;
  return {
    ...result,
    content: [{ ...first, text: first.text.replace(/^\*\*Total:\*\*.*$/m, total => `${total}\n${line}`) }, ...rest],
    structuredContent: { ...result.structuredContent, reportDesigns: reports },
  };
}

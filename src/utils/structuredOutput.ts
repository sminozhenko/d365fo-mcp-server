/**
 * MCP structured output (`structuredContent` on the result) for the three tools whose
 * answer a client or agent most often acts on by number: build_d365fo_project,
 * run_bp_check and find_references.
 *
 * The text stays the answer an agent reads. The structured part carries the facts a
 * program would otherwise scrape out of that text: did it pass, how many errors, which
 * findings, how many references and whether that count was searched at all.
 *
 * The schemas below are NOT published as the tools' `outputSchema`: MCP allows
 * structuredContent without one, and publishing them would add ~1,300 characters to every
 * session's tool list while the text an agent reads stays the same. They document the
 * shape, pick the tools withStructuredContent applies to, and are what the tests check
 * results against. Every result of these tools passes through withStructuredContent, which
 * always adds `ok` and `summary`; the tool adds the rest on its main paths. Lists are bounded
 * here, because structuredContent is not cut by the response cap that bounds the text; the
 * exception is find_references on the xref route, whose list is the rows of its text, which
 * that route already sizes to the cap.
 *
 * The schemas name the fields a caller acts on. The tools return a few more (mode,
 * durationSec, kind, column, elementType, model, referenceType).
 */

const STR = { type: 'string' } as const;
const INT = { type: 'integer' } as const;
const BOOL = { type: 'boolean' } as const;

/** Most items a structured list carries. The text says how many there are in all. */
export const STRUCTURED_LIST_CAP = 100;

const common = {
  ok: BOOL,
  summary: STR,
};

export const OUTPUT_SCHEMAS: Readonly<Record<string, Record<string, unknown>>> = {
  build_d365fo_project: {
    type: 'object',
    properties: {
      ...common,
      status: STR,
      model: STR,
      errors: INT,
      warnings: INT,
      diagnostics: {
        type: 'array',
        items: {
          type: 'object',
          properties: { severity: STR, object: STR, member: STR, line: INT, message: STR },
        },
      },
    },
  },
  run_bp_check: {
    type: 'object',
    properties: {
      ...common,
      model: STR,
      checked: INT,
      notChecked: INT,
      newFindings: INT,
      knownFindings: INT,
      findings: {
        type: 'array',
        items: {
          type: 'object',
          properties: { moniker: STR, path: STR, severity: STR, message: STR },
        },
      },
    },
  },
  find_references: {
    type: 'object',
    properties: {
      ...common,
      target: STR,
      searched: BOOL,
      total: INT,
      totalIsLowerBound: BOOL,
      source: STR,
      listed: INT,
      bySide: {
        type: 'array',
        items: { type: 'object', properties: { from: STR, total: INT, listed: INT } },
      },
      sections: {
        type: 'array',
        items: {
          type: 'object',
          properties: { title: STR, lines: { type: 'array', items: STR }, note: STR },
        },
      },
      references: {
        type: 'array',
        items: {
          type: 'object',
          properties: { caller: STR, path: STR, file: STR, line: INT },
        },
      },
    },
  },
};

/** The first non-empty line of the text, without markdown heading marks. */
function firstLine(result: any): string {
  const text = result?.content?.find((c: any) => c?.type === 'text')?.text;
  if (typeof text !== 'string') return '';
  const line = text.split(/\r?\n/).find((l: string) => l.trim().length > 0) ?? '';
  return line.replace(/^#+\s*/, '').trim().slice(0, 300);
}

/**
 * The facts every find_references answer states in its header: whether the count is a
 * count ("**Total References Found:** N", "**Total:** N") or not a count of zero at all.
 * Read from the header because the tool has some twenty answers and they share it.
 */
export function referencesHeaderFacts(text: string): { searched?: boolean; total?: number; totalIsLowerBound?: boolean; target?: string } {
  const facts: { searched?: boolean; total?: number; totalIsLowerBound?: boolean; target?: string } = {};
  const target = /^# References to (?:label )?`([^`]+)`/m.exec(text);
  if (target) facts.target = target[1];
  if (/NOT a count of zero|were NOT searched/.test(text)) facts.searched = false;
  const total = /^\*\*Total(?: References Found)?:\*\* (at least )?(\d+)(\+)?/m.exec(text);
  if (total) {
    facts.total = Number(total[2]);
    if (total[1] || total[3]) facts.totalIsLowerBound = true;
    if (facts.searched === undefined) facts.searched = true;
  }
  return facts;
}

/** Tools whose structuredContent carries the text answer as `sections` (see withSections). */
const SECTIONS_IN_STRUCTURED = new Set(['find_references']);

/** One part of the text answer: a note (`> ` lines), or lines under an optional heading. */
export type AnswerSection =
  | { note: string }
  | { title?: string; lines: string[] };

/**
 * Split a markdown answer on its own structure: a `# ` / `## ` heading or a `---` rule
 * starts a section, and a run of `> ` lines is a note. Lines are kept as written; blank
 * lines are dropped outside code blocks. A code block is copied whole, so X++ in it is
 * never read as a heading or a note. With `skipRows`, the `## 📍` section is left out.
 */
export function answerSections(text: string, skipRows = false): AnswerSection[] {
  const out: AnswerSection[] = [];
  const src = text.split('\n');
  let open: { title?: string; lines: string[] } | null = null;
  let inRows = false;
  const add = (line: string) => {
    if (inRows) return;
    if (!open) out.push(open = { lines: [] });
    open.lines.push(line);
  };
  for (let i = 0; i < src.length; i++) {
    const line = src[i];
    if (line.startsWith('```')) {
      // A block the response cap cut has no end: its lines are then read one by one, so
      // the cut notice after them is still a note.
      const end = src.findIndex((l, k) => k > i && l.startsWith('```'));
      if (end > 0) {
        for (; i < end; i++) add(src[i]);
        add(src[end]);
        continue;
      }
    }
    const heading = /^##? (.*)$/.exec(line);
    if (heading) {
      inRows = skipRows && heading[1].startsWith('📍');
      if (inRows) {
        open = null;
      } else {
        out.push(open = { title: heading[1], lines: [] });
      }
    } else if (/^---\s*$/.test(line)) {
      inRows = false;
      open = null;
    } else if (/^>( |$)/.test(line)) {
      const note = [line.replace(/^> ?/, '')];
      while (i + 1 < src.length && /^>( |$)/.test(src[i + 1])) note.push(src[++i].replace(/^> ?/, ''));
      out.push({ note: note.join('\n') });
      inRows = false;
      open = null;
    } else if (line.trim()) {
      add(line);
    }
  }
  return out;
}

/**
 * A section as it holds when `references` has every listed row: without the "Showing" count
 * of the text (`listed` gives the count of the data), and with a cut notice that no longer
 * claims rows are missing.
 */
function forCompleteRows(s: AnswerSection): AnswerSection {
  if ('note' in s) {
    const cutAt = /^✂️ Response truncated at (\d+) chars/.exec(s.note)?.[1];
    if (cutAt === undefined) return s;
    return {
      note: `✂️ The text of this reply was cut at ${cutAt} chars. \`references\` holds every row listed; ` +
        'what follows the rows in the text may be missing here.',
    };
  }
  return { ...s, lines: s.lines.filter(l => !l.startsWith('**Showing:**')) };
}

/**
 * Leave out what an xref answer already says in its fields: the title (`target`), the
 * total and the rows shown (`total`, `listed`), the source (`source`) and the code and
 * metadata counts (`bySide`). Kept, because no field says it: a total that is only a lower
 * bound (its line can give the maximum), a source other than the bridge (it can say how
 * old the export is), and top callers that count rows not listed.
 */
function withoutRepeats(sections: AnswerSection[], sc: any): AnswerSection[] {
  const repeated = (line: string) =>
    (line.startsWith('**Total:**') && sc.totalIsLowerBound !== true) ||
    line.startsWith('_Source: C# bridge (DYNAMICSXREFDB)') ||
    line.startsWith('- From X++ code: ');
  const callersAddNothing = (lines: string[]) =>
    sc.listed === sc.total || lines.every(l => l.endsWith('(1 call(s))'));
  const out: AnswerSection[] = [];
  for (const s of sections) {
    if ('note' in s) {
      out.push(s);
      continue;
    }
    if (s.title?.startsWith('🔝') && callersAddNothing(s.lines)) continue;
    const lines = s.lines.filter(l => !repeated(l));
    if (lines.length === 0) continue;
    out.push(s.title === undefined || s.title.startsWith('References to ') ? { lines } : { title: s.title, lines });
  }
  return out;
}

/**
 * Put the final text answer into structuredContent as `sections`. Some clients (Claude
 * Code among them) give the model structuredContent INSTEAD of the text when a result has
 * both, so everything the text says (the cut and sample notes, the advice, the notes the
 * handler appends) must be in the structured part as well, in a field or in a section.
 *
 * Nothing is sent twice: when `references` holds every row the text lists (`listed`),
 * the rows section is left out, and an xref answer also leaves out what its other fields
 * say (withoutRepeats). An answer with no rows as data keeps them in their section. Run on
 * the result as returned, after the cap and every appended note.
 */
export function withSections(toolName: string, result: any): any {
  if (!SECTIONS_IN_STRUCTURED.has(toolName) || !result?.structuredContent || typeof result.structuredContent !== 'object') {
    return result;
  }
  const text = result.content?.find((c: any) => c?.type === 'text')?.text;
  if (typeof text !== 'string') return result;
  const sc = result.structuredContent;
  const rows = Array.isArray(sc.references) ? sc.references.length : 0;
  const rowsAreData = rows > 0 && sc.listed === rows;
  const sections = rowsAreData ? answerSections(text, true).map(forCompleteRows) : answerSections(text);
  return {
    ...result,
    structuredContent: { ...sc, sections: rowsAreData && sc.source === 'xref' ? withoutRepeats(sections, sc) : sections },
  };
}

/**
 * Add `ok` and `summary` to a result of a tool with an output schema, keeping whatever
 * structuredContent the tool set. Results of other tools pass through unchanged.
 */
export function withStructuredContent(toolName: string, result: any): any {
  if (!OUTPUT_SCHEMAS[toolName] || !result || typeof result !== 'object') return result;
  const own = result.structuredContent && typeof result.structuredContent === 'object' ? result.structuredContent : {};
  const derived = toolName === 'find_references'
    ? referencesHeaderFacts(result?.content?.find((c: any) => c?.type === 'text')?.text ?? '')
    : {};
  return {
    ...result,
    structuredContent: { ok: result.isError !== true, summary: firstLine(result), ...derived, ...own },
  };
}

/** Characters the structuredContent of a result takes once it is complete. */
export function structuredSize(toolName: string, result: any): number {
  return JSON.stringify(withSections(toolName, withStructuredContent(toolName, result)).structuredContent ?? null).length;
}

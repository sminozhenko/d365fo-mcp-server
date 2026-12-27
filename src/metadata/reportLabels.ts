/**
 * The labels in the expressions of a report's design: `=Labels!@SYS5209`.
 *
 * The cross-reference database records a caption or prompt that is only a label, not a
 * label in an expression. A design is either plain AxReport elements (`<Caption>`) or an
 * RDL document stored as escaped text (`&lt;Value&gt;`), so both name the place of a label.
 */

/** One label in one kind of place of an object. */
export interface LabelUse {
  label: string;
  /** The element that holds it: Value, Hidden, … */
  place: string;
  uses: number;
}

const LABEL_IN_EXPRESSION = /Labels!(@(?:[A-Za-z]\w*:)?\w+)/gi;
const OPENING_TAG = /(?:&lt;|<)([A-Za-z][\w:.]*)(?:\s(?:(?!&gt;)[^<>])*)?(?:&gt;|>)/g;
/** Expressions are short; the element that holds one opens at most this far before it. */
const LOOK_BACK = 4000;

export function reportLabelUses(xml: string): LabelUse[] {
  const found = new Map<string, LabelUse>();
  for (const match of xml.matchAll(LABEL_IN_EXPRESSION)) {
    const before = xml.slice(Math.max(0, match.index - LOOK_BACK), match.index);
    const place = [...before.matchAll(OPENING_TAG)].at(-1)?.[1] ?? 'expression';
    const key = `${match[1].toLowerCase()} ${place}`;
    const use = found.get(key);
    if (use) use.uses++;
    else found.set(key, { label: match[1], place, uses: 1 });
  }
  return [...found.values()];
}

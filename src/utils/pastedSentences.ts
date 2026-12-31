import { readHeading } from './pastedHeadings';
import { readLabelled } from './pastedLabels';
import { isGroupHeading } from './pastedParts';
import { STEP_WORDS, startsLikeStep } from './pastedStepWords';
import { withoutBullet } from './pastedText';

// Puts running text back together where a narrow screen broke its lines, and takes it apart into
// sentences. Both only look at a few characters around each break, so they stay linear.

/** Never the end of a sentence. */
const ABBREVIATIONS = new Set('approx e.g i.e eg ie vs dr mr mrs ms st ca incl max'.split(' '));
/** The end of one only when an instruction follows: 'Bake 10 min. Serve.', but '350 F. Convection'. */
const SHORT_UNITS = new Set('min mins hr hrs sec secs tbsp tbs tsp oz lb lbs pkg f c deg g kg ml l qt pt gal in'.split(' '));

/** A line that ends in one of these goes on: 'thin with the'. */
const OPEN_END = /(?:^|[ (])(?:a|an|and|about|at|by|for|from|in|into|my|of|or|per|plus|the|to|until|up to|with|your|approx\.)$|[(&+]$|\p{L}-$/iu;

const CAPITAL = /^["'(\u201C\u2018]?[\p{Lu}\p{Lo}\p{Extended_Pictographic}]/u;
const SENTENCE_BREAK = /[.!?\u2026]["')\u201D\u2019]{0,2} (?=["'(\u201C\u2018]?[\p{Lu}\p{Lo}\p{Extended_Pictographic}])/gu;
const NUMBERED = /^(?:step )?\d{1,3}[.):](?: |$)|^step \d{1,3}$/i;

const tail = (line: string) => line.slice(-24);

/** True when the line cannot end where it does: after 'with the', 'and', or inside brackets. */
export function endsOpen(line: string): boolean {
  const end = line.slice(-80);
  return OPEN_END.test(tail(line)) || end.lastIndexOf('(') > end.lastIndexOf(')');
}

/** True when the full stop at `at` ends a sentence, given the text after it. */
function isFullStop(text: string, at: number, next: string): boolean {
  if (text[at] !== '.') return true;
  const word = /(?:^|[^\p{L}.])(\p{L}[\p{L}.]{0,7})$/u.exec(text.slice(Math.max(0, at - 10), at))?.[1].toLowerCase();
  if (!word) return true;
  if (ABBREVIATIONS.has(word)) return false;
  return !SHORT_UNITS.has(word) || next === '' || (CAPITAL.test(next) && startsLikeStep(next));
}

/** True when the line ends a sentence, given the line after it ('' when there is none). */
export function endsSentence(line: string, next = ''): boolean {
  const end = /[.!?\u2026]["')\u201D\u2019]{0,2}$/.exec(line.slice(-3));
  return end !== null && isFullStop(line, line.length - end[0].length, next);
}

/** The sentences of a text, at most `max`; the rest stays in the last one. */
export function splitSentences(text: string, max: number): string[] {
  const sentences: string[] = [];
  let from = 0;
  for (const { 0: mark, index } of text.matchAll(SENTENCE_BREAK)) {
    if (sentences.length + 1 >= max) break;
    const next = index + mark.length;
    if (!isFullStop(text, index, text.slice(next, next + 24))) continue;
    sentences.push(text.slice(from, next - 1));
    from = next;
  }
  sentences.push(text.slice(from));
  return sentences;
}

export const isBulleted = (line: string) => withoutBullet(line) !== line;
export const isNumbered = (line: string) => NUMBERED.test(line);
const startsItem = (line: string) => isBulleted(line) || isNumbered(line);

/** How the text's lines were broken. */
export interface Wrapping {
  /** The longest line, when the lines are those of a narrow screen; else 0. */
  width: number;
}

export function wrappingOf(lines: readonly string[]): Wrapping {
  const wrapped = lines.some(
    (line, i) =>
      i > 0 && /^\p{Ll}/u.test(line) && !STEP_WORDS.test(line) && lines[i - 1].length >= 25 && !/[.!?:]$/.test(lines[i - 1])
  );
  return { width: wrapped ? lines.reduce((width, line) => Math.max(width, line.length), 0) : 0 };
}

/** True when the next line's first word had no room on this one, more or less. */
export function isFull(line: string, next: string, { width }: Wrapping): boolean {
  const space = next.slice(0, 30).indexOf(' ');
  const word = space < 0 ? Math.min(next.length, 30) : space;
  return width >= 25 && line.length + 1 + word > width * 0.85;
}

/** True when the next line goes on with this one. `isTitle`: only a clear case counts. */
function goesOn(line: string, next: string, wrapping: Wrapping, isTitle: boolean): boolean {
  if (startsItem(next) || isGroupHeading(next) || readHeading(next) || [line, next].some(readLabelled)) return false;
  // Text can follow 'Tips: use ripe' on the next line, but not the heading 'Tips'.
  if (readHeading(line)?.rest === '') return false;
  if (endsOpen(line)) return true;
  const full = isFull(line, next, wrapping);
  const capital = CAPITAL.test(next);
  if (isTitle) return full && !capital && !endsSentence(line, next);
  if (full && !line.endsWith(':')) return endsSentence(line, next) || !capital || !STEP_WORDS.test(next);
  // 'boil the pasta', 'fry the garlic': one step a line, typed without capitals.
  const isOwnLine = STEP_WORDS.test(next) || (wrapping.width === 0 && /^\p{Ll}/u.test(next));
  if (isOwnLine && !line.endsWith(',')) return false;
  return !capital && !line.endsWith(':') && !endsSentence(line, next);
}

/** Lines that belong together as one; a word broken at its hyphen gets no space. */
export function joinLines(lines: readonly string[]): string {
  return lines.map((line, i) => (i === 0 || /\p{L}-$/u.test(tail(lines[i - 1])) ? line : ` ${line}`)).join('');
}

/** The lines with the wrapped ones joined. `titled`: the first line is a title. */
export function joinWrapped(lines: readonly string[], wrapping: Wrapping, titled = false): string[] {
  const groups: string[][] = [];
  lines.forEach((line, i) => {
    if (i > 0 && goesOn(lines[i - 1], line, wrapping, titled && i === 1)) groups[groups.length - 1].push(line);
    else groups.push([line]);
  });
  return groups.map(joinLines);
}

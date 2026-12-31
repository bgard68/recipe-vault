import { isHeadingName } from './pastedHeadings';
import { LABELS, nameOf, readLabelled } from './pastedLabels';

// Recognises what a social media page puts around a post: hashtags, who posted it and when, its
// buttons and its counts. Every pattern takes the whole line, so that a line of the recipe that
// only mentions one of these words stays.

const LONGEST = 200;

/** '#2' and '#1M' are sizes, not tags. */
const HASHTAG = /^#(?:\p{L}|[\p{N}_]+\p{L}{3})[\p{L}\p{M}\p{N}_]*[,.]?$/u;

const BUTTONS = new Set(
  (
    'follow|following|see translation|see original|rate this translation|see more|see less|...see more|\u2026see more|\u2026 see more|... more|\u2026 more|' +
    'like|comment|send|reply|suggested for you|original audio'
  ).split('|')
);
/** 'Some Page \u00B7 Follow' */
const PAGE_AND_FOLLOW = /^.{1,80} ?[\u00B7\u2022] ?follow(?:ing)?$/i;
const POSTER = /^poster based in [^.!?]{1,80}$/i;
/** '5h \u00B7', 'Edited \u00B7 3w' */
const AGE = /^(?:\d{1,2}[hdwmy] ?[\u00B7\u2022](?: ?edited|.{0,4})|edited ?[\u00B7\u2022] ?\d{1,2}[hdwmy])$/i;
/** The full stops that hold a post's paragraphs apart. */
const DOTS = /^[.\u00B7\u2022\u2026 ]+$/;
/** '5h' and '1.2K' alone: in a recipe the first is a cooking time. */
const BARE_AGE_OR_COUNT = /^(?:\d{1,2}[hdwmy]|\d{1,3}(?:\.\d)?K)$/;

const COUNT = '\\d[\\d.,]{0,9} ?[KM]? (?:likes?|comments?|shares?|reactions?|views?|followers?|reposts?|saves?)';
const COUNTS = new RegExp(`^${COUNT}(?:[ ,|\\u00B7\\u2022]{1,3}${COUNT}){0,4}$`, 'i');
/** Other lines that stand between a post and the comments on it. */
const FOOT = /^(?:like[ |\u00B7\u2022]{1,3}comment[ |\u00B7\u2022]{1,3}(?:share|send)(?:[ |\u00B7\u2022]{1,3}(?:share|send))?|most relevant|all comments|(?:write|add) a comment(?:\.{3}|\u2026)?|view (?:all \d{1,6}|more) comments|liked by .{1,80} and [\d.,]{1,10}[KM]? others)$/i;

/** 'N comments' is left to readHeading, which knows it as the place where the comments begin. */
const isFoot = (line: string) => FOOT.test(line) || (COUNTS.test(line) && !/^\d{1,6} comments$/i.test(line));

const isPageLine = (line: string) =>
  BUTTONS.has(line.toLowerCase()) || PAGE_AND_FOLLOW.test(line) || POSTER.test(line) || AGE.test(line) || DOTS.test(line);

/**
 * The line without the hashtags it ends in; '' when it holds nothing else. They stay unless a sentence
 * ended before them: in 'Top with fresh #basil #mint' they are its words.
 */
function withoutHashtags(line: string): string {
  if (!line.includes('#')) return line;
  let end = line.length;
  while (end > 0) {
    const from = line.lastIndexOf(' ', end - 1) + 1;
    // A longer word is no hashtag, and is not worth reading.
    if (end - from > LONGEST || !HASHTAG.test(line.slice(from, end))) break;
    end = from > 0 ? from - 1 : 0;
  }
  const rest = line.slice(0, end);
  return rest === '' || /[.!?\u2026)]$/.test(rest) ? rest : line;
}

/**
 * The lines without a social media page's own. Where the comments on a post begin, `footMark` is
 * put in place of the line, when one is given.
 */
export function withoutPageLines(lines: readonly string[], footMark?: string): string[] {
  const kept: string[] = [];
  let previous = '';
  let afterPageLine = true;
  for (const line of lines) {
    const label = LABELS.get(nameOf(previous));
    previous = line;
    // '1h' under 'Cook time' and '#soup' under 'Tags' are those labels' values.
    const isValue = label || readLabelled(line)?.label === 'tags' || (line.startsWith('#') && isHeadingName(nameOf(line)));
    const text = isValue ? line : withoutHashtags(line);
    if (!text) continue;
    const isShort = !isValue && text.length <= LONGEST;
    const isEnd = isShort && isFoot(text);
    if (isEnd && footMark) kept.push(footMark);
    // At the top of the page, or under another of its lines, a bare '5h' is the post's age.
    afterPageLine = isEnd || (isShort && (isPageLine(text) || (afterPageLine && BARE_AGE_OR_COUNT.test(text))));
    if (!afterPageLine) kept.push(text);
  }
  return kept;
}

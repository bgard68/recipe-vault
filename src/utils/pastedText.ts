// Turns untrusted pasted text into plain text: tags removed, entities decoded, invisible
// characters dropped. It is a scanner, not a DOM parser, so nothing is ever run or loaded. Every
// step is linear in the input, because the input is chosen by whoever wrote the page.

const LINE_BREAKS = /\r\n?|[\u000B\u000C\u0085\u2028\u2029]/g;
/**
 * Control characters except tab and newline, unpaired surrogates, and characters that show
 * nothing but change how text reads or compares: zero-width, bidirectional controls, soft hyphen,
 * tag characters and noncharacters.
 */
const INVISIBLE =
  /[\u0000-\u0008\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFF0-\uFFFB\uFFFE\uFFFF\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}\p{Cs}]/gu;
/** The same between two digits, where leaving nothing would turn '1' and '1/2' into '11/2'. */
const INVISIBLE_IN_NUMBER = new RegExp(`(\\d)(?:${INVISIBLE.source})+(?=\\d)`, 'gu');
/** Letters that show as empty space: Hangul fillers and the blank Braille pattern. */
const BLANK_LETTERS = /[\u115F\u1160\u2800\u3164\uFFA0]/g;
/** Stands where a tag was until dropInvisible takes it out, so digits on its two sides stay apart. */
const TAG_MARK = '\uFFFE';
/** Long runs of combining marks are junk, and sorting them makes normalize() slow. */
const EXCESS_MARKS = /(\p{M}{8})\p{M}+/gu;
/** A '<' that could open a tag. '<' is in the set so that '<<b' cannot leave '<b' behind. */
const TAG_OPENING = /<(?=[a-z/!?<])/gi;

const BLOCK_TAGS = new Set(
  ('address article aside blockquote body br dd div dl dt figcaption figure footer form h1 h2 h3 h4 h5 h6 ' +
    'head header hr html li main nav ol option p pre section table tbody thead title tr ul').split(' ')
);
const BLOCK_TAG_HINT = /<(?:br|p|li|div|ol|ul|h[1-6]|tr)\b/i;

const ENTITIES = new Map<string, string>([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['nbsp', ' '],
  ['ensp', ' '], ['emsp', ' '], ['thinsp', ' '], ['shy', TAG_MARK], ['zwj', TAG_MARK], ['zwnj', TAG_MARK],
  ['frac12', '\u00BD'], ['frac14', '\u00BC'], ['frac34', '\u00BE'], ['frac13', '\u2153'],
  ['frac23', '\u2154'], ['frac18', '\u215B'], ['frac38', '\u215C'], ['frac58', '\u215D'],
  ['frac78', '\u215E'], ['frasl', '\u2044'], ['deg', '\u00B0'], ['times', '\u00D7'],
  ['ndash', '\u2013'], ['mdash', '\u2014'], ['hellip', '\u2026'], ['bull', '\u2022'],
  ['middot', '\u00B7'], ['lsquo', '\u2018'], ['rsquo', '\u2019'], ['ldquo', '\u201C'],
  ['rdquo', '\u201D'], ['copy', '\u00A9'], ['reg', '\u00AE'], ['trade', '\u2122'],
  ['agrave', '\u00E0'], ['aacute', '\u00E1'], ['acirc', '\u00E2'], ['atilde', '\u00E3'],
  ['auml', '\u00E4'], ['aring', '\u00E5'], ['aelig', '\u00E6'], ['ccedil', '\u00E7'],
  ['egrave', '\u00E8'], ['eacute', '\u00E9'], ['ecirc', '\u00EA'], ['euml', '\u00EB'],
  ['iacute', '\u00ED'], ['icirc', '\u00EE'], ['iuml', '\u00EF'], ['ntilde', '\u00F1'],
  ['oacute', '\u00F3'], ['ocirc', '\u00F4'], ['ouml', '\u00F6'], ['oslash', '\u00F8'],
  ['ugrave', '\u00F9'], ['uacute', '\u00FA'], ['ucirc', '\u00FB'], ['uuml', '\u00FC'],
  ['szlig', '\u00DF'], ['Eacute', '\u00C9'], ['Ouml', '\u00D6'], ['Uuml', '\u00DC'],
]);

function dropInvisible(text: string): string {
  return text
    .replace(LINE_BREAKS, '\n')
    .replace(BLANK_LETTERS, ' ')
    .replace(INVISIBLE_IN_NUMBER, '$1 ')
    .replace(INVISIBLE, '');
}

/** One entity's text; null when it is not one, and then it stays as typed. */
function entityText(name: string): string | null {
  if (!name.startsWith('#')) return ENTITIES.get(name) ?? null;
  const hex = /^#x([0-9a-f]{1,6})$/i.exec(name);
  const decimal = /^#(\d{1,7})$/.exec(name);
  if (!hex && !decimal) return null;
  const code = hex ? parseInt(hex[1], 16) : Number(decimal![1]);
  return code <= 0x10ffff ? String.fromCodePoint(code) : TAG_MARK;
}

/** Decodes each entity once, so '&amp;lt;' becomes '&lt;'. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#?[a-z0-9]{1,8});/gi, (whole, name: string) => entityText(name) ?? whole);
}

/**
 * Finds the end of a tag, or -1. With `perLine` a tag ends on the line it starts on: in plain text
 * a '<' is often only a sign, and must not take the lines up to some later '>' with it. Calls go
 * forward through the text, and each position is remembered, so many badly formed tags stay linear.
 */
function tagEndFinder(text: string, perLine: boolean) {
  const reach = (found: number) => (found < 0 ? text.length : found);
  let limit = perLine ? -1 : text.length;
  let close = -1;
  let quotesFrom = 0;
  return (from: number): number => {
    if (limit < from) limit = reach(text.indexOf('\n', from));
    if (close < from) close = reach(text.indexOf('>', from));
    if (close >= limit) return -1;
    if (from >= quotesFrom) {
      let quote = '';
      for (let i = from; i < limit; i++) {
        const c = text[i];
        if (quote) {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === '>') {
          return i;
        }
      }
      // An unclosed quote read to the limit. Doing that again for each later tag would be quadratic.
      quotesFrom = limit;
    }
    return close;
  };
}

/** Finds the next match of a global pattern, asking no more once there is none left. */
function nextMatchFinder(text: string, pattern: RegExp) {
  let exhausted = false;
  return (from: number): number => {
    if (exhausted) return -1;
    pattern.lastIndex = from;
    const match = pattern.exec(text);
    if (!match) exhausted = true;
    return match ? match.index : -1;
  };
}

/**
 * Removes tags, comments, and script and style elements with their content. Block tags become
 * line breaks, others leave a TAG_MARK. A '<' whose tag never closes is dropped and the text after
 * it kept.
 */
function stripTags(text: string, perLine: boolean): string {
  if (!text.includes('<')) return text;
  const tagEnd = tagEndFinder(text, perLine);
  // A browser ends a comment at --!> too.
  const commentEnd = nextMatchFinder(text, /--!?>/g);
  const rawTextEnds = {
    script: nextMatchFinder(text, /<\/script/gi),
    style: nextMatchFinder(text, /<\/style/gi),
  };
  const kept: string[] = [];
  let position = 0;
  for (;;) {
    const open = text.indexOf('<', position);
    if (open < 0) break;
    kept.push(text.slice(position, open));
    position = open + 1;
    if (!/[a-z/!?]/i.test(text.charAt(position))) {
      kept.push('<');
      continue;
    }
    // '<!-->' and '<!--->' are whole comments: a browser shows what follows them.
    const empty = /^!---?>/.exec(text.slice(position, position + 5));
    if (empty) {
      kept.push(TAG_MARK);
      position += empty[0].length;
      continue;
    }
    if (text.startsWith('!--', position)) {
      const end = commentEnd(position + 3);
      if (end >= 0) {
        kept.push(TAG_MARK);
        position = text.indexOf('>', end) + 1;
        continue;
      }
    }
    const end = tagEnd(position);
    if (end < 0) continue;
    const closing = text[position] === '/';
    const nameAt = closing ? position + 1 : position;
    const name = (/^[a-z0-9]+/i.exec(text.slice(nameAt, nameAt + 12))?.[0] ?? '').toLowerCase();
    position = end + 1;
    if (!closing && (name === 'script' || name === 'style')) {
      const contentEnd = rawTextEnds[name](position);
      if (contentEnd >= 0) position = contentEnd;
    }
    if (BLOCK_TAGS.has(name)) kept.push('\n');
    else if (name === 'td' || name === 'th') kept.push(' ');
    else kept.push(TAG_MARK);
  }
  kept.push(text.slice(position));
  return kept.join('');
}

/**
 * Plain text, possibly of several lines. Escaped markup is decoded and stripped again, as sites
 * often escape twice. Whatever the nesting, the result holds no '<' that could open a tag.
 */
function toPlainText(raw: string, perLine = false): string {
  let text = dropInvisible(raw);
  for (let round = 0; round < 3 && /[<&]/.test(text); round++) {
    const next = dropInvisible(decodeEntities(stripTags(text, perLine)));
    if (next === text) break;
    text = next;
  }
  text = dropInvisible(stripTags(text, perLine));
  // The opening check comes last: normalize() can itself make a letter (the Kelvin sign is a K).
  return text.replace(EXCESS_MARKS, '$1').normalize('NFC').replace(TAG_OPENING, '');
}

const splitLines = (text: string) => text.split('\n').map(collapse).filter(Boolean);

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** The text as one line. */
export function cleanText(raw: string): string {
  return collapse(toPlainText(raw));
}

/** The lines of text copied from a page, without the blank ones; block tags end a line too. */
export function cleanLines(raw: string): string[] {
  return splitLines(toPlainText(raw, true));
}

/** The lines of a JSON-LD field. When it is HTML, a raw line break in it is only a space. */
export function cleanFieldLines(raw: string): string[] {
  return splitLines(toPlainText(BLOCK_TAG_HINT.test(raw) ? raw.replace(/[\r\n]/g, ' ') : raw));
}

/** The lines that markup alone makes in a text; a raw line break is a space. */
export function cleanMarkupLines(raw: string): string[] {
  return splitLines(toPlainText(raw.replace(LINE_BREAKS, ' ').replace(/\n/g, ' ')));
}

const BULLET = /^(?:[-*+\u2022\u2023\u25E6\u25AA\u25CF\u25CB\u25A2\u25A1\u2610\u2611\u2713\u2714\u00B7\u2013\u2014]|\[[ x]?\]) ?/i;

/** The line without the bullet, dash or check box a list puts in front of it. */
export function withoutBullet(line: string): string {
  return line.replace(BULLET, '');
}

/** At most `max` code units, never ending in half a character. */
export function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  const endsInHalf = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, endsInHalf ? max - 1 : max).trimEnd();
}

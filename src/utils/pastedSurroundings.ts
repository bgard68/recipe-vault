// Recognises lines around a pasted recipe that are certainly not part of it: an email's greeting
// and sign-off, and a recipe card's unit and quantity buttons.

const NAME = String.raw`\p{Lu}[\p{L}'\u2019-]{0,30}(?:(?: (?:and|&))? \p{Lu}[\p{L}'\u2019-]{0,30}){0,3}`;
const KISSES = '(?: ?x{1,5})?';
const CLOSING =
  '(?:[Ll]ove|[Ll]ots of love|[Mm]uch love|[Aa]ll my love|[Bb]est wishes|[Bb]est regards|[Kk]ind regards|[Ww]arm regards|[Rr]egards|[Cc]heers|[Yy]ours sincerely|[Ss]incerely)';

/** 'Hi Sam,' on a line of its own. A title does not end in a comma. */
const GREETING = /^(?:hi|hello|hey|dear)(?: [^\s,]{1,30}){0,4},$/i;
const CLOSING_ALONE = new RegExp(`^${CLOSING},$`);
const NAME_ALONE = new RegExp(`^${NAME}${KISSES}\\.?$`, 'u');
/** 'Love, Mum'; after 'Love,' also a name in lower case. */
const CLOSING_AND_NAME = new RegExp(`^(?:${CLOSING}, ?${NAME}|[Ll]ove, ?\\p{Ll}{1,30})${KISSES}\\.?$`, 'u');
/** What mail programs add. */
const MAIL_FOOTER =
  /^(?:sent from (?:my )?(?:iphone|ipad|(?:mobile )?phone|mobile(?: device)?|android(?: (?:phone|device))?|samsung(?: galaxy)?(?: smartphone)?|outlook(?: for (?:ios|android))?|gmail(?: mobile)?|yahoo mail(?: (?:for|on) (?:iphone|android))?|mail for windows)|get outlook for (?:ios|android))\.?$/i;

const UNIT_NAME = '(?:us customary|us|imperial|metric)(?: units)?';
const UNIT_BUTTONS = new RegExp(`^(?:(?:us customary|metric)(?: units)?|${UNIT_NAME} ?[-\\u2013\\u2014|/\\u2022 ] ?${UNIT_NAME})$`, 'i');
/** Two or more of them: '2x' alone may belong to the line after it. */
const QUANTITY_BUTTONS = /^(?:(?:0\.5|1\/2|\u00BD|\d{1,2}) ?[x\u00D7] ?){2,8}$/i;

const LONGEST = 100;

export function isGreeting(line: string): boolean {
  return line.length <= LONGEST && GREETING.test(line);
}

/** 'Plum Pie!', which could be a title; 'Hope you love it!' could not. */
export function isExclaimedTitle(line: string): boolean {
  if (line.length > LONGEST || !line.endsWith('!')) return false;
  const words = line.split(' ');
  return words.length > 1 && words.every((word) => /^(?:\p{Lu}|(?:a|and|for|in|of|on|the|with)$|&$)/u.test(word));
}

/** The buttons a recipe card has above its ingredients: 'US Customary - Metric', '1x 2x 3x'. */
export function isCardButtons(line: string): boolean {
  return line.length <= LONGEST && (UNIT_BUTTONS.test(line) || QUANTITY_BUTTONS.test(line));
}

/**
 * How many of the lines come before an email's sign-off. Only the very end is looked at, where
 * nothing of the recipe follows. `mayBeStep` tells a line that could be a step from a name.
 */
export function endWithoutSignOff(lines: string[], mayBeStep: (line: string) => boolean): number {
  let end = lines.length;
  const lineAt = (index: number) => (index >= 0 && lines[index].length <= LONGEST ? lines[index] : '');
  while (MAIL_FOOTER.test(lineAt(end - 1))) end--;

  const last = lineAt(end - 1);
  const name = last.slice(last.indexOf(',') + 1).trim();
  if (mayBeStep(name)) return end;
  if (CLOSING_AND_NAME.test(last)) return end - 1;
  return NAME_ALONE.test(last) && CLOSING_ALONE.test(lineAt(end - 2)) ? end - 2 : end;
}

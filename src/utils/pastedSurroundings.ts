// Recognises lines around a pasted recipe that are not part of it: an email's greeting and
// sign-off.

const NAME = String.raw`\p{Lu}[\p{L}'\u2019-]{0,30}(?:(?: (?:and|&))? \p{Lu}[\p{L}'\u2019-]{0,30}){0,3}`;
const KISSES = '(?: ?x{1,5})?';
const CLOSING =
  '(?:[Ll]ove|[Ww]ith love|[Ll]ots of love|[Mm]uch love|[Aa]ll my love|[Bb]est wishes|[Bb]est regards|[Kk]ind regards|[Ww]arm regards|[Rr]egards|[Cc]heers|' +
  '[Yy]ours|[Yy]ours sincerely|[Ss]incerely|[Aa]ll the best|[Tt]alk soon|[Ss]ee you soon|' +
  '[Tt]hanks(?: again| so much| a lot)?|[Mm]any thanks|[Tt]hank you(?: so much)?)';
/** These also start an instruction: 'Best, Next Day'. */
const UNSURE_CLOSING = '(?:[Bb]est|[Tt]ake care|[Ww]armly)';
/** So on one line only a single name may follow them, or two joined by 'and'. */
const SINGLE_NAME = String.raw`(?:(?:Aunt|Auntie|Uncle) )?\p{Lu}[\p{L}'\u2019-]{0,30}(?: (?:and|&) \p{Lu}[\p{L}'\u2019-]{0,30})?`;
/** Words that show a capitalised line to be an instruction: 'Best, Served Warm', 'Take care, Hot Pan'. */
const NOT_A_NAME =
  /(?:^| )(?:served?|serving|chilled|warm|hot|cold|cool|fresh|eaten|eat|enjoyed|enjoy|made|kept|keep|stored?|contents|steam|oil|pan|oven|with|when|if|it|not|very|next|overnight|tomorrow)(?=[ .]|$)/i;

/** 'Hi Sam,' on a line of its own. A title does not end in a comma. */
const GREETING = /^(?:hi|hello|hey|dear)(?: [^\s,]{1,30}){0,4},$/i;
const ONE_NAME = "(?:(?:aunt|aunty|auntie|uncle|cousin|mr|mrs|ms|miss|dr)\\.? )?\\p{L}[\\p{L}'\\u2019-]{0,30}";
/** One person or two. 'Hello Dolly Bars' has a word too many, and so stays a title. */
const NAMED = `${ONE_NAME}(?: (?:and|&) ${ONE_NAME})?`;
const GREETING_END = '(?:[!.\\u2026]{1,3}| ?[-\\u2013\\u2014])?';
const GREETING_ALONE = new RegExp(`^(?:hi|hey|hello)${GREETING_END}$`, 'i');
/** 'Hi Sam!' may greet, but a recipe can be called 'Hey Pesto!'. 'Hi Protein' and 'Hello Dolly' name food. */
const POSSIBLE_GREETING = new RegExp(
  `^(?:hi|hey|hello|dear) (?!(?:doll(?:y|ies)|protein|fib(?:re|er)|carb|energy|hat|tea|ball|rise|lo)(?!\\p{L}))${NAMED}${GREETING_END}$`,
  'iu'
);

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]{0,6}';
/**
 * What a page prints under a title: who wrote it, when, its rating or its time. Not any line with
 * a number: '7-Layer Dip' and '5 Ingredient Cookies' are titles.
 */
const UNDER_TITLE = new RegExp(
  '^(?:by|posted|published|updated|last updated|written by|recipe by|rated|rating) |' +
    '\\d.*\\b(?:votes?|ratings?|reviews?|comments?|stars?|likes?|shares?|views?|ago)\\b|' +
    `\\b${MONTH}\\.? \\d|\\d(?:st|nd|rd|th)? ${MONTH}\\b|` +
    '^\\d[\\d ]*(?:mins?|minutes?|hrs?|hours?)$|^[^\\p{L}]*$',
  'iu'
);

const CLOSING_ALONE = new RegExp(`^(?:${CLOSING}|${UNSURE_CLOSING})[,!]$`);
const NAME_ALONE = new RegExp(`^${NAME}${KISSES}\\.?$`, 'u');
/** 'Love, Mum'; after 'Love,' also a name in lower case. */
const CLOSING_AND_NAME = new RegExp(
  `^(?:${CLOSING}, ?${NAME}|${UNSURE_CLOSING}, ?${SINGLE_NAME}|[Ll]ove, ?\\p{Ll}{1,30})${KISSES}\\.?$`,
  'u'
);
/** What mail programs add. */
const MAIL_FOOTER =
  /^(?:sent from (?:my )?(?:iphone|ipad|(?:mobile )?phone|mobile(?: device)?|android(?: (?:phone|device))?|samsung(?: galaxy)?(?: smartphone)?|outlook(?: for (?:ios|android))?|gmail(?: mobile)?|yahoo mail(?: (?:for|on) (?:iphone|android))?|mail for windows)|get outlook for (?:ios|android))\.?$/i;

const LONGEST = 100;

/** A line that greets someone and cannot be the recipe's title. */
export function isGreeting(line: string): boolean {
  return line.length <= LONGEST && (GREETING.test(line) || GREETING_ALONE.test(line));
}

/** A line that greets someone, unless it turns out to be the recipe's title. */
export function mayBeGreeting(line: string): boolean {
  return line.length <= LONGEST && POSSIBLE_GREETING.test(line);
}

/** Could be the title that follows a greeting, and not a description, a byline, a date or a rating. */
export function isShortTitle(line: string): boolean {
  return line.length <= 60 && line.split(' ').length <= 6 && !UNDER_TITLE.test(line);
}

/** 'Plum Pie!', which could be a title; 'Hope you love it!' could not. */
export function isExclaimedTitle(line: string): boolean {
  if (line.length > LONGEST || !line.endsWith('!')) return false;
  const words = line.split(' ');
  return words.length > 1 && words.every((word) => /^(?:\p{Lu}|(?:a|and|for|in|of|on|the|with)$|&$)/u.test(word));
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
  if (mayBeStep(name) || NOT_A_NAME.test(name)) return end;
  if (CLOSING_AND_NAME.test(last)) return end - 1;
  return NAME_ALONE.test(last) && CLOSING_ALONE.test(lineAt(end - 2)) ? end - 2 : end;
}

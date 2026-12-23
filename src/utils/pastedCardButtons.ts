// Recognises the buttons a recipe card has above its ingredients, which switch its units and
// scale it: 'US Customary - Metric', 'Switch to metric', '1x 2x 3x', and the same one per line.

const MEASURE = '(?:us customary|us|imperial|metric|cups|grams|ounces)(?: (?:units|measurements|measures))?';
const SEPARATOR = ' ?[-\\u2013\\u2014|/\\u2022 ] ?';
/** 'US Customary' and 'Metric' alone name nothing else; 'US' or 'Cups' alone might. */
const UNIT_ROW = new RegExp(
  `^(?:(?:us customary|metric)(?: units)?|(?:units?:? )?${MEASURE}(?:${SEPARATOR}${MEASURE}){1,3})$`,
  'i'
);
const UNIT_SWITCH = new RegExp(
  `^(?:(?:switch|change|convert|toggle)(?: units| measurements)? to|(?:show|view|display)(?: in)?) ${MEASURE}$`,
  'i'
);
const QUANTITY = '(?:0\\.5|1\\/2|\\u00BD|\\d{1,2}) ?[x\\u00D7]';
/** Two or more of them: '2x' alone may belong to the line after it. */
const QUANTITY_ROW = new RegExp(`^(?:scale:? )?(?:${QUANTITY} ?){2,8}$`, 'i');

/** One button of a row that was copied with each button on its own line. */
const ONE_UNIT = new RegExp(`^(?:${MEASURE}|scale:?|units?:?)$`, 'i');
const ONE_QUANTITY = new RegExp(`^${QUANTITY}$`, 'i');

const LONGEST = 100;

type Kind = 'row' | 'unit' | 'quantity' | null;

function kindOf(line: string): Kind {
  if (line.length > LONGEST) return null;
  if (UNIT_ROW.test(line) || UNIT_SWITCH.test(line) || QUANTITY_ROW.test(line)) return 'row';
  if (ONE_QUANTITY.test(line)) return 'quantity';
  return ONE_UNIT.test(line) ? 'unit' : null;
}

/**
 * The lines without a recipe card's buttons. A line that is only certain to be one beside others
 * ('US', '2x') goes only when they are there: 'US' next to another unit or two quantities, '2x' next
 * to another quantity. Otherwise it stays, for the user to see.
 */
export function withoutCardButtons(lines: readonly string[]): string[] {
  const kinds = lines.map(kindOf);
  const kept: string[] = [];
  let at = 0;
  while (at < lines.length) {
    let end = at;
    while (end < lines.length && kinds[end] !== null) end++;
    if (end === at) {
      kept.push(lines[at++]);
      continue;
    }
    const run = kinds.slice(at, end);
    const quantities = run.filter((kind) => kind === 'quantity').length;
    for (; at < end; at++) {
      const alone = quantities < 2 && (kinds[at] === 'quantity' || run.length - quantities < 2);
      if (kinds[at] !== 'row' && alone) kept.push(lines[at]);
    }
  }
  return kept;
}

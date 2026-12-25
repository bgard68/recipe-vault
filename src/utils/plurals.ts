// A recipe that names '1 cup' or '2 fillets' needs the other word when it is scaled or added up:
// '2 cups', '1 fillet'. Only words that are certain; every other text stays as it was written.
import { parseQuantity } from './format';

interface Measured {
  amount: string;
  unit: string;
  item: string;
}

/** Every plural here is its singular with letters after it, so the user's own letters can be kept. */
const plurals = (words: string) => new Map(words.split(' ').map((pair) => pair.split('/') as [string, string]));
const UNITS = plurals(
  'cup/cups can/cans jar/jars clove/cloves fillet/fillets slice/slices stick/sticks sleeve/sleeves package/packages packet/packets ' +
    'bag/bags box/boxes bottle/bottles carton/cartons bunch/bunches pinch/pinches'
);
const ITEMS = plurals(
  'egg/eggs yolk/yolks onion/onions carrot/carrots lemon/lemons lime/limes apple/apples potato/potatoes tomato/tomatoes ' +
    'jalapeño/jalapeños pepper/peppers cucumber/cucumbers orange/oranges'
);
/** What can stand before such a word without being what is counted, as 'wedges' and 'cream of' are. */
const DESCRIBING = new Set(['yellow', 'red', 'white', 'green', 'brown', 'sweet', 'ripe', 'whole', 'russet', 'roma', 'egg', 'bell', 'english']);

/** 'can', also in 'small can', '(14 oz) can' and 'can (14 oz)'. */
const UNIT = /^((?:small|medium|large|\([^()]*\)) )?([a-z]+)( \([^()]*\))?$/i;
const SIZE_OR_NOTHING = /^(?:small|medium|large)?$/i;

/** The word as it goes with one or with more, in its own capitals; unchanged when it is all in capitals or not in the list. */
function inNumber(word: string, more: boolean, words: Map<string, string>): string {
  const lower = word.toLowerCase();
  if (word === word.toUpperCase()) return word;
  if (more) return word + (words.get(lower)?.slice(word.length) ?? '');
  const singular = [...words].find(([, plural]) => plural === lower)?.[0];
  return singular ? word.slice(0, singular.length) : word;
}

/** 'yellow onion, diced' as 'yellow onions, diced': the last word before the first comma. */
function itemInNumber(item: string, more: boolean): string {
  const comma = item.indexOf(',');
  const name = comma < 0 ? item : item.slice(0, comma);
  const words = name.split(' ');
  const word = words.pop() ?? '';
  if (!words.every((other) => DESCRIBING.has(other.toLowerCase()))) return item;
  return [...words, inNumber(word, more, ITEMS)].join(' ') + item.slice(name.length);
}

/** The row with its unit, or what it counts, in the singular or plural that goes with its amount, 'about' or not. */
export function agreeInNumber<T extends Measured>(row: T): T {
  const count = parseQuantity(row.amount.replace(/^(?:about|less than) /, ''));
  if (count === null || count <= 0) return row;
  if (SIZE_OR_NOTHING.test(row.unit)) {
    // '1/2 egg' and '2/3 large eggs' are both said.
    return count < 1 ? row : { ...row, item: itemInNumber(row.item, count > 1) };
  }
  const unit = row.unit.replace(
    UNIT,
    (_, before = '', word: string, after = '') => `${before}${inNumber(word, count > 1, UNITS)}${after}`
  );
  return { ...row, unit };
}

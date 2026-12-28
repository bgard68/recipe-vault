/** Without the characters that are easily taken for one another: l and I, O and 0, 1. */
const SYMBOLS = '!@#$%*-_=+?,';
const CHARACTER_SETS = ['abcdefghijkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', SYMBOLS];
const ALL = CHARACTER_SETS.join('');
const LENGTH = 16;
/** Numbers from here on are drawn again: they would make the first characters of ALL more likely. */
const FAIR_LIMIT = Math.floor(2 ** 32 / ALL.length) * ALL.length;
/**
 * Enough for a thousand passwords drawn in vain. One in eleven drawn is allowed, so a random source needs about
 * 180 numbers; one that keeps giving numbers no password can be made of ends in an error here, rather than in
 * a page that hangs.
 */
const MOST_DRAWS = 1000 * LENGTH;

type FillRandom = (numbers: Uint32Array<ArrayBuffer>) => void;

function randomCharacter(fillRandom: FillRandom): string {
  const numbers = new Uint32Array(1);
  do fillRandom(numbers);
  while (numbers[0] >= FAIR_LIMIT);
  return ALL[numbers[0] % ALL.length];
}

/** What a password must be, beyond 16 characters of the four sets. */
function isAllowed(password: string[]): boolean {
  return (
    // Microsoft asks for three of the four kinds; with all four it passes whichever three are counted.
    CHARACTER_SETS.every((set) => password.some((character) => set.includes(character))) &&
    // A comma somewhere, or more than one: the owner's rule, against lists of comma-separated values.
    password.includes(',') &&
    // A letter or a digit first and last: a symbol there passes for the punctuation around the password and
    // is left behind, and a sheet of a spreadsheet takes one that begins with = + - or @ for a formula.
    !SYMBOLS.includes(password[0]) &&
    !SYMBOLS.includes(password[LENGTH - 1]) &&
    // No character twice in a row: a pair is what is miscounted when a password is typed from a note.
    password.every((character, place) => character !== password[place - 1])
  );
}

/**
 * A new random password that `isAllowed`. One that is not is drawn again as a whole, never mended, so that
 * every allowed password is as likely as any other.
 */
export function strongPassword(fillRandom: FillRandom = (numbers) => crypto.getRandomValues(numbers)): string {
  let draws = 0;
  const counted: FillRandom = (numbers) => {
    if (draws === MOST_DRAWS) throw new Error('No password: the random numbers could not be used.');
    draws += 1;
    fillRandom(numbers);
  };
  for (;;) {
    const password = Array.from({ length: LENGTH }, () => randomCharacter(counted));
    if (isAllowed(password)) return password.join('');
  }
}

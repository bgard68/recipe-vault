/** Without the characters that are easily taken for one another: l and I, O and 0, 1. */
const CHARACTER_SETS = ['abcdefghijkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%*-_=+?'];
const ALL = CHARACTER_SETS.join('');
const LENGTH = 16;
/** Numbers from here on are drawn again: they would make the first characters of ALL more likely. */
const FAIR_LIMIT = Math.floor(2 ** 32 / ALL.length) * ALL.length;

type FillRandom = (numbers: Uint32Array<ArrayBuffer>) => void;

function randomCharacter(fillRandom: FillRandom): string {
  const numbers = new Uint32Array(1);
  do fillRandom(numbers);
  while (numbers[0] >= FAIR_LIMIT);
  return ALL[numbers[0] % ALL.length];
}

/**
 * A new random password with at least one character of each set. One that lacks a set is drawn again as a
 * whole, so that every password with all four is as likely as any other.
 */
export function strongPassword(fillRandom: FillRandom = (numbers) => crypto.getRandomValues(numbers)): string {
  for (;;) {
    const password = Array.from({ length: LENGTH }, () => randomCharacter(fillRandom));
    if (CHARACTER_SETS.every((set) => password.some((character) => set.includes(character)))) return password.join('');
  }
}

// The password made on the sign-in card: every character equally likely in every place, from the
// browser's cryptographic source and no other.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strongPassword } from '../src/utils/strongPassword.ts';

const SETS = ['abcdefghijkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%*-_=+?,'];
const ALPHABET = SETS.join('');
const LETTERS_AND_DIGITS = SETS.slice(0, 3).join('');

test('a password has 16 characters, some of each kind, and any character can be in any place but a symbol in the first and the last', () => {
  const seen = Array.from({ length: 16 }, () => new Set());
  // Enough that a character is missing from a place by chance less than once in a billion runs.
  for (let i = 0; i < 4000; i += 1) {
    const password = [...strongPassword()];
    assert.equal(password.length, 16);
    for (const set of SETS) assert.ok(password.some((c) => set.includes(c)), `${password.join('')} has none of ${set}`);
    password.forEach((c, place) => seen[place].add(c));
  }
  // Also the check that nothing outside the four sets is used, such as an l that looks like a 1.
  seen.forEach((inPlace, place) => {
    const allowed = place === 0 || place === 15 ? LETTERS_AND_DIGITS : ALPHABET;
    assert.equal([...inPlace].sort().join(''), [...allowed].sort().join(''), `in place ${place}`);
  });
});

test('a number that would favour some characters is drawn again', () => {
  // From here up to 2^32 the numbers no longer cover the whole alphabet.
  const limit = 2 ** 32 - (2 ** 32 % ALPHABET.length);
  const steady = () => {
    let n = 0;
    return (numbers) => numbers.forEach((_, i) => (numbers[i] = 7 * n++));
  };
  const good = steady();
  const uneven = [limit, 2 ** 32 - 1];
  let draws = 0;
  const everyOtherDrawUneven = (numbers) => {
    draws += 1;
    if (draws % 2 === 0) good(numbers);
    else numbers.fill(uneven[((draws - 1) / 2) % 2]);
  };
  assert.equal(strongPassword(everyOtherDrawUneven), strongPassword(steady()));
});

test('without the browser\'s cryptographic source there is no password, rather than a weak one', (t) => {
  t.mock.method(crypto, 'getRandomValues', () => {
    throw new Error('no random source');
  });
  assert.throws(() => strongPassword(), /no random source/);
});

test('every password has a comma, in any place but the first and the last, which hold a letter or a digit', () => {
  const commaSeen = new Set();
  let mostCommas = 0;
  for (let i = 0; i < 4000; i += 1) {
    const password = [...strongPassword()];
    const commas = password.flatMap((character, place) => (character === ',' ? [place] : []));
    assert.ok(commas.length > 0, `${password.join('')} has no comma`);
    for (const place of [0, 15]) {
      assert.ok(LETTERS_AND_DIGITS.includes(password[place]), `${password.join('')} has a symbol in place ${place}`);
    }
    commas.forEach((place) => commaSeen.add(place));
    mostCommas = Math.max(mostCommas, commas.length);
  }
  assert.deepEqual([...commaSeen].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  // One comma and no more would leave out allowed passwords, and make the others more likely.
  assert.ok(mostCommas > 1, 'no password had more than one comma');
});

test('no character comes twice in a row', () => {
  for (let i = 0; i < 4000; i += 1) {
    const password = strongPassword();
    for (let place = 1; place < password.length; place += 1) {
      assert.notEqual(password[place], password[place - 1], `${password} has ${password[place]} twice in a row`);
    }
  }
});

/** A random source that gives the numbers these characters are made of, one text after the other. */
const spelling = (...texts) => {
  const waiting = [...texts.join('')].map((character) => ALPHABET.indexOf(character));
  return (numbers) => numbers.forEach((_, i) => (numbers[i] = waiting.shift()));
};

test('a password that breaks a rule is drawn again as a whole, not mended', () => {
  const allowed = 'kT7=pXw3Rm,hY9cB';
  assert.equal(strongPassword(spelling(allowed)), allowed);
  const brokenOnes = {
    'a character twice in a row': 'kT7=pXww3Rm,hY9c',
    'no number': 'kTq=pXwzRm,hYecB',
    'no small letter': 'KT7=PXW3RM,HY9CB',
    'no capital letter': 'kt7=pxw3rm,hy9cb',
    'no comma': 'kT7=pXw3Rm+hY9cB',
    'a symbol first': '=T7kpXw3Rm,hY9cB',
    'a comma first': ',T7kpXw3Rm=hY9cB',
    'a symbol last': 'kT7=pXw3Rm,hY9c?',
    'a comma last': 'kT7=pXw3Rm+hY9c,',
  };
  for (const [why, broken] of Object.entries(brokenOnes)) {
    assert.equal(broken.length, 16);
    assert.equal(strongPassword(spelling(broken, allowed)), allowed, `kept or mended one with ${why}`);
  }
});

test('a random source that gives nothing usable ends in an error, not in a page that hangs', () => {
  const awkward = {
    'nothing at all': () => {},
    'always the highest number': (numbers) => numbers.fill(2 ** 32 - 1),
    'always the same number': (numbers) => numbers.fill(7),
    'two numbers in turn': (numbers, asked) => numbers.fill(asked % 2 ? 30 : 3),
    'no number or symbol ever': (numbers, asked) => numbers.fill(asked % 48),
    'every character but the comma': (numbers, asked) => numbers.fill(asked % 67),
  };
  for (const [name, fill] of Object.entries(awkward)) {
    let asked = 0;
    // A generator that never stops asking fails here. A time limit on the test would not end it: nothing
    // else runs while it draws, the clock of the limit included.
    const counting = (numbers) => {
      if (asked === 16000) throw new Error(`${name}: asked for more than 16000 numbers`);
      fill(numbers, asked++);
    };
    assert.throws(() => strongPassword(counting), /^Error: No password: the random numbers could not be used\.$/, name);
    assert.ok(asked <= 16000, `${name}: asked for ${asked} numbers`);
  }
});

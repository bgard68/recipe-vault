// The password made on the sign-in card: every character equally likely in every place, from the
// browser's cryptographic source and no other.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strongPassword } from '../src/utils/strongPassword.ts';

const SETS = ['abcdefghijkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%*-_=+?'];
const ALPHABET = SETS.join('');

test('a password has 16 characters, some of each kind, and any character can be in any place', () => {
  const seen = Array.from({ length: 16 }, () => new Set());
  // Enough that a character is missing from a place by chance less than once in a billion runs.
  for (let i = 0; i < 4000; i += 1) {
    const password = [...strongPassword()];
    assert.equal(password.length, 16);
    for (const set of SETS) assert.ok(password.some((c) => set.includes(c)), `${password.join('')} has none of ${set}`);
    password.forEach((c, place) => seen[place].add(c));
  }
  // Also the check that nothing outside the four sets is used, such as an l that looks like a 1.
  for (const inPlace of seen) assert.equal([...inPlace].sort().join(''), [...ALPHABET].sort().join(''));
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

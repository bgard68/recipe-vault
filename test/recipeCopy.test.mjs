// The title of a duplicated recipe, which the API must accept, and the message that names the copy.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copySavedMessage, copyTitle, freeCopyMark } from '../src/utils/recipeCopy.ts';

const API_TITLE_LIMIT = 200;
const EMOJI = '🍲'; // Two code units, so a cut can fall inside it.
const MARK = ' (Copy)';

const message = (parts) =>
  copySavedMessage({
    title: 'Soup',
    mark: MARK,
    droppedLinks: 0,
    filtersCleared: false,
    originalOpen: false,
    ...parts,
  });

test('a title keeps all of its text while the mark still fits', () => {
  const title = 'n'.repeat(193);
  assert.equal(copyTitle(title, MARK), `${title} (Copy)`);
  assert.equal(copyTitle(title, MARK).length, API_TITLE_LIMIT);
});

for (const length of [194, 200]) {
  test(`a title of ${length} characters is cut to make room for the mark`, () => {
    const copy = copyTitle('n'.repeat(length), MARK);
    assert.equal(copy, `${'n'.repeat(193)} (Copy)`);
    assert.equal(copy.length, API_TITLE_LIMIT);
  });
}

test('a cut inside an emoji leaves the whole emoji out, in the title and in the message', () => {
  assert.equal(copyTitle(`${'n'.repeat(192)}${EMOJI}`, MARK), `${'n'.repeat(192)} (Copy)`);
  assert.equal(message({ title: `${'n'.repeat(39)}${EMOJI}` }), `Copy saved as "${'n'.repeat(39)}… (Copy)".`);
});

for (const [name, title, listed, expected] of [
  ['the first copy has no number', 'Soup', ['Soup', 'Stew (Copy)'], ' (Copy)'],
  ['the next copies count up', 'Soup', ['Soup', 'Soup (Copy)', 'Soup (Copy 2)'], ' (Copy 3)'],
  ['a number that is free again is used', 'Soup', ['Soup (Copy)', 'Soup (Copy 3)'], ' (Copy 2)'],
  // What the list holds is the cut title, so that is what must be compared.
  ['a long title is compared as it is saved', 'n'.repeat(200), [`${'n'.repeat(193)} (Copy)`], ' (Copy 2)'],
]) {
  test(`${name}, and the title fits the API's limit`, () => {
    const mark = freeCopyMark(title, listed.map((t) => ({ title: t })));
    assert.equal(mark, expected);
    assert.ok(copyTitle(title, mark).length <= API_TITLE_LIMIT);
  });
}

const SAVED = 'Copy saved as "Soup (Copy)".';
const MESSAGES = [
  ['nothing else to say', {}, SAVED],
  ['one link left out', { droppedLinks: 1 }, `${SAVED} 1 http link was left out (links must be https).`],
  ['two links left out', { droppedLinks: 2 }, `${SAVED} 2 http links were left out (links must be https).`],
  ['filters cleared', { filtersCleared: true }, `${SAVED} The search and filters were cleared to show the copy.`],
  ['the original open', { originalOpen: true }, `${SAVED} You're still viewing the original.`],
  [
    'everything at once',
    { droppedLinks: 2, filtersCleared: true, originalOpen: true },
    `${SAVED} 2 http links were left out (links must be https). ` +
      "The search and filters were cleared to show the copy. You're still viewing the original.",
  ],
];
for (const [name, parts, expected] of MESSAGES) {
  test(`the message with ${name}`, () => {
    assert.equal(message(parts), expected);
  });
}

test('the message gives a title of 40 characters in full, and shortens one of 41', () => {
  const forty = 'n'.repeat(40);
  assert.equal(message({ title: forty }), `Copy saved as "${forty} (Copy)".`);
  assert.equal(message({ title: `${forty}n` }), `Copy saved as "${forty}… (Copy)".`);
});

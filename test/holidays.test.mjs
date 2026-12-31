// The holidays (src/utils/holidays.ts): ordinary tags, recognised however people type them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tagsFrom } from '../src/utils/buildRecipeInput.ts';
import { HOLIDAYS, holidayOf, holidaysIn } from '../src/utils/holidays.ts';
import { RECIPE_LIMITS } from '../src/utils/pastedLimits.ts';

const nameOf = (tag) => holidayOf(tag)?.name;
const namesIn = (...tagLists) => holidaysIn(tagLists.map((tags) => ({ tags }))).map(({ name }) => name);

test('every holiday is one tag, saved as it is written here, and is found by its tag and its name', () => {
  for (const holiday of HOLIDAYS) {
    assert.deepEqual(tagsFrom(holiday.tag), [holiday.tag]);
    assert.ok(holiday.tag.length <= RECIPE_LIMITS.MaxTagLength);
    assert.equal(nameOf(holiday.tag), holiday.name);
    assert.equal(nameOf(holiday.name), holiday.name);
  }
});

test('a holiday is recognised with any capitals, apostrophe or spaces, and with a # in front', () => {
  for (const typed of ["New Year's", 'new years', 'NEW YEAR\u2019S', "#new year's", ' #New   Years ', '# new years']) {
    assert.equal(nameOf(typed), "New Year's", typed);
  }
});

test('a tag that only looks like a holiday is not one', () => {
  for (const tag of ['', '#', 'christmas cookies', 'pre-easter', 'new year', 'july', 'soup']) {
    assert.equal(nameOf(tag), undefined, tag);
  }
});

test("the recipes' holidays come in the order of the year, each once, without other tags", () => {
  assert.deepEqual(namesIn(['christmas', 'soup'], ['#Christmas', 'easter'], [], ['new years', 'Easter']), [
    "New Year's",
    'Easter',
    'Christmas',
  ]);
  assert.deepEqual(namesIn(['soup'], []), []);
});

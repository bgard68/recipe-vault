// The meal plan's rules: calendar days in any time zone, and changes to the plan that can be
// applied again. The parts that depend on the user's time zone run in a child process with TZ set.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import {
  addDays,
  dayOf,
  firstDayOfWeek,
  formatDay,
  isDay,
  msUntilTomorrow,
  weekOf,
} from '../src/utils/calendarDays.ts';
import {
  addEntry,
  changeEntry,
  dayError,
  newEntry,
  parseServings,
  removedNote,
  removeEntry,
  shoppingAdditions,
} from '../src/utils/mealPlan.ts';

const MODULE = new URL('../src/utils/calendarDays.ts', import.meta.url).href;
const REGISTER = new URL('./support/register.mjs', import.meta.url).href;

/** Runs an expression using the calendar module (as `d`) with the process in the time zone. */
function inZone(zone, expression) {
  const code = `const d = await import(${JSON.stringify(MODULE)}); console.log(JSON.stringify(${expression}));`;
  const run = spawnSync(process.execPath, ['--import', REGISTER, '--input-type=module', '-e', code], {
    encoding: 'utf8',
    env: { ...process.env, TZ: zone },
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

const HOUR = 3_600_000;

test('the day is the one where the user is, not the one in UTC', () => {
  const at = (iso) => `d.dayOf(new Date('${iso}'))`;
  assert.equal(inZone('America/Los_Angeles', at('2026-01-01T07:59:59Z')), '2025-12-31');
  assert.equal(inZone('America/Los_Angeles', at('2026-01-01T08:00:00Z')), '2026-01-01');
  assert.equal(inZone('Pacific/Auckland', at('2026-02-28T11:00:00Z')), '2026-03-01');
  assert.equal(inZone('Asia/Kolkata', at('2028-02-28T18:30:00Z')), '2028-02-29');
  assert.equal(inZone('UTC', at('2026-06-30T23:59:59Z')), '2026-06-30');
});

test('tomorrow starts after 23 or 25 hours when the clocks change, and where midnight is skipped', () => {
  const wait = (local) => `d.msUntilTomorrow(new Date(${local}))`;
  assert.equal(inZone('America/New_York', wait('2026, 2, 8')), 23 * HOUR);
  assert.equal(inZone('America/New_York', wait('2026, 10, 1')), 25 * HOUR);
  // Sao Paulo went from 23:59:59 on 3 November 2018 straight to 01:00 on the 4th.
  assert.equal(inZone('America/Sao_Paulo', wait('2018, 10, 3, 23')), HOUR);
  assert.equal(
    inZone('America/Sao_Paulo', `(() => { const n = new Date(2018, 10, 3, 23); return d.dayOf(new Date(n.getTime() + d.msUntilTomorrow(n))); })()`),
    '2018-11-04'
  );
});

test('weeks and names of days are the same in every time zone, across clock changes', () => {
  const expression = `[d.weekOf('2026-03-08', 7), d.weekOf('2026-11-01', 1), d.formatDay('2026-03-08', 'full', 'en-US'), d.addDays('2018-11-03', 1), d.addDays('2011-12-29', 1)]`;
  const expected = [
    ['2026-03-08', '2026-03-09', '2026-03-10', '2026-03-11', '2026-03-12', '2026-03-13', '2026-03-14'],
    ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01'],
    'Sunday, March 8, 2026',
    '2018-11-04',
    '2011-12-30',
  ];
  for (const zone of ['America/New_York', 'America/Sao_Paulo', 'Pacific/Apia', 'Pacific/Kiritimati', 'UTC']) {
    assert.deepEqual(inZone(zone, expression), expected, zone);
  }
});

test('days are added across month ends, year ends and leap days', () => {
  assert.equal(addDays('2026-01-31', 1), '2026-02-01');
  assert.equal(addDays('2025-12-31', 1), '2026-01-01');
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
  assert.equal(addDays('2028-03-01', -1), '2028-02-29');
});

test('only real days in the exact form are days', () => {
  for (const day of ['2028-02-29', '2026-12-31', '0050-01-01']) assert.equal(isDay(day), true, day);
  const bad = ['', '2026-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '2026-4-1', '2026-04-01T00:00', ' 2026-04-01', '2026-04-01\n', '<b>'];
  for (const day of bad) assert.equal(isDay(day), false, JSON.stringify(day));
  assert.throws(() => addDays('2026-02-30', 1), RangeError);
});

test('the week starts as the locale says, else on Monday', () => {
  assert.equal(firstDayOfWeek('en-US'), 7);
  assert.equal(firstDayOfWeek('en-GB'), 1);
  assert.equal(firstDayOfWeek('ar-EG'), 6);
  assert.equal(firstDayOfWeek(undefined), 1);
  assert.equal(weekOf('2026-03-04', 6)[0], '2026-02-28');
  assert.equal(weekOf('2026-03-01', 1)[0], '2026-02-23');
  assert.equal(weekOf('2026-03-01', 7)[0], '2026-03-01');

  const real = Object.getOwnPropertyDescriptor(Intl.Locale.prototype, 'getWeekInfo');
  const realProperty = Object.getOwnPropertyDescriptor(Intl.Locale.prototype, 'weekInfo');
  delete Intl.Locale.prototype.getWeekInfo;
  delete Intl.Locale.prototype.weekInfo;
  try {
    assert.equal(firstDayOfWeek('en-US'), 1, 'a browser that does not tell');
    Object.defineProperty(Intl.Locale.prototype, 'weekInfo', { configurable: true, get: () => ({ firstDay: 7 }) });
    assert.equal(firstDayOfWeek('en-US'), 7, 'a browser with the older property');
  } finally {
    delete Intl.Locale.prototype.weekInfo;
    if (real) Object.defineProperty(Intl.Locale.prototype, 'getWeekInfo', real);
    if (realProperty) Object.defineProperty(Intl.Locale.prototype, 'weekInfo', realProperty);
  }
});

test('days are named in the locale', () => {
  assert.equal(formatDay('2026-03-02', 'full', 'de-DE'), 'Montag, 2. März 2026');
  assert.equal(formatDay('2026-03-02', 'weekday', 'fr-FR'), 'lundi');
  assert.equal(formatDay('2026-03-02', 'date', 'en-US'), 'Mar 2');
});

test('a day can be named without its year', () => {
  assert.equal(formatDay('2026-03-02', 'withoutYear', 'en-US'), 'Monday, March 2');
  assert.equal(formatDay('2026-03-02', 'withoutYear', 'de-DE'), 'Montag, 2. März');
});

test('the wait for tomorrow is never zero', () => {
  assert.equal(msUntilTomorrow(new Date(2026, 0, 5, 23, 59, 59, 999)), 1);
  assert.equal(dayOf(new Date(2026, 0, 5, 23, 59, 59, 999)), '2026-01-05');
});

const TODAY = '2026-03-04';
const recipe = { id: 'r1', title: 'Soup', servings: 4 };
const entry = (id, date = TODAY) => ({ id, date, recipeId: 'r1', title: 'Soup', servings: 4 });
const fill = (count, date) => Array.from({ length: count }, (_, i) => entry(`${date}-${i}`, date));

test('adding again after a conflict adds nothing', () => {
  const mine = newEntry(recipe, TODAY, 6);
  assert.deepEqual({ ...mine, id: '' }, { id: '', date: TODAY, recipeId: 'r1', title: 'Soup', servings: 6 });
  assert.match(mine.id, /^[A-Za-z0-9_-]{1,100}$/);
  const once = addEntry({ entries: [] }, mine, TODAY).plan;
  const again = addEntry(once, mine, TODAY);
  assert.equal(again.plan, once);
  assert.equal(again.added, true);
});

test('a new entry never has servings the server refuses', () => {
  const servings = [0, 1, 2.6, 100, 101, 999, NaN, Infinity].map((n) => newEntry(recipe, TODAY, n).servings);
  assert.deepEqual(servings, [1, 1, 3, 100, 100, 100, 1, 1]);
});

test('changing and removing can be applied again, and leave a plan without the entry alone', () => {
  const plan = { entries: [entry('a'), entry('b')] };
  const changed = changeEntry(plan, 'a', '2026-03-05', 2);
  assert.deepEqual(changed.entries, [{ ...entry('a', '2026-03-05'), servings: 2 }, entry('b')]);
  assert.equal(changeEntry(changed, 'a', '2026-03-05', 2), changed);
  const removed = removeEntry(plan, 'a');
  assert.deepEqual(removed.entries, [entry('b')]);
  assert.equal(removeEntry(removed, 'a'), removed);
  assert.equal(changeEntry(removed, 'a', TODAY, 9), removed);
  assert.deepEqual(plan.entries, [entry('a'), entry('b')], 'the plan given is not modified');
});

test('changing one field leaves the other as the plan has it now', () => {
  const newer = { entries: [{ ...entry('a', '2026-03-05'), servings: 8 }, entry('b')] };
  const moved = changeEntry(newer, 'a', '2026-03-07');
  assert.deepEqual(moved.entries, [{ ...entry('a', '2026-03-07'), servings: 8 }, entry('b')]);
  assert.equal(changeEntry(moved, 'a', '2026-03-07'), moved);
  const resized = changeEntry(newer, 'a', undefined, 2);
  assert.deepEqual(resized.entries, [{ ...entry('a', '2026-03-05'), servings: 2 }, entry('b')]);
  assert.equal(changeEntry(resized, 'a', undefined, 2), resized);
  assert.equal(changeEntry(newer, 'a'), newer, 'neither field was changed');
});

test('a full plan loses its oldest entry of more than 8 weeks ago, and only as many as needed', () => {
  const old = '2026-01-06'; // 57 days before TODAY; 2026-01-07 is exactly 8 weeks.
  const older = '2025-12-01';
  const plan = { entries: [entry('old', old), entry('older', older), ...fill(198, TODAY)] };
  const { plan: next, added, removed } = addEntry(plan, entry('new'), TODAY);
  assert.deepEqual([added, removed, next.entries.length], [true, 1, 200]);
  assert.ok(!next.entries.some((e) => e.id === 'older'));
  assert.ok(next.entries.some((e) => e.id === 'old'));
  assert.ok(next.entries.some((e) => e.id === 'new'));
  assert.match(removedNote(1), /1 recipe planned more than 8 weeks ago was removed/);
});

test('a full plan with nothing older than 8 weeks is left as it is', () => {
  const plan = { entries: [entry('edge', '2026-01-07'), ...fill(199, TODAY)] };
  const result = addEntry(plan, entry('new'), TODAY);
  assert.deepEqual([result.plan, result.added, result.removed], [plan, false, 0]);
  const justOver = { entries: [entry('edge', '2026-01-06'), ...fill(199, TODAY)] };
  assert.equal(addEntry(justOver, entry('new'), TODAY).removed, 1, 'a day older makes room');
  const room = { entries: [entry('old', '2020-01-01'), ...fill(198, TODAY)] };
  assert.equal(addEntry(room, entry('new'), TODAY).removed, 0, 'nothing is removed while there is room');
});

test('a full plan refuses a day of more than 8 weeks ago, so making the same adds again loses nothing more', () => {
  const today = '2026-12-22';
  const full = { entries: [entry('older', '2026-10-01'), entry('old', '2026-10-08'), ...fill(198, today)] };
  const longAgo = entry('long-ago', '2026-08-18');
  assert.deepEqual(addEntry(full, longAgo, today), { plan: full, added: false, removed: 0 });

  const bothAdds = (plan) => addEntry(addEntry(plan, longAgo, today).plan, entry('new', '2026-12-25'), today).plan;
  const once = bothAdds(full);
  assert.deepEqual(once.entries, [...full.entries.slice(1), entry('new', '2026-12-25')]);
  assert.deepEqual(bothAdds(once), once);

  // The 8 weeks themselves are not refused, and a plan with room takes any day.
  assert.equal(addEntry(full, entry('edge', '2026-10-27'), today).added, true);
  assert.equal(addEntry({ entries: full.entries.slice(1) }, longAgo, today).added, true);
});

test('a plan over its limit loses as many old entries as it takes', () => {
  const over = { entries: [entry('older', '2020-01-01'), entry('old', '2020-01-02'), ...fill(199, TODAY)] };
  const { plan, removed } = addEntry(over, entry('new'), TODAY);
  assert.deepEqual([plan.entries.length, removed], [200, 2]);
  assert.match(removedNote(2), /2 recipes planned more than 8 weeks ago were removed/);
});

test('the shopping list gets each recipe with planned servings divided by its own', () => {
  const recipes = new Map([['r1', recipe], ['r0', { id: 'r0', title: 'Odd', servings: 0 }]]);
  const entries = [{ ...entry('a'), servings: 6 }, { ...entry('b'), recipeId: 'gone' }, { ...entry('c'), recipeId: 'r0' }];
  assert.deepEqual(shoppingAdditions(entries, recipes), [
    { recipe, factor: 1.5 },
    { recipe: recipes.get('r0'), factor: 1 },
  ]);
});

test('typed servings and days are checked', () => {
  assert.deepEqual(['1', ' 12 ', '100'].map(parseServings), [1, 12, 100]);
  for (const bad of ['', '0', '-1', '1.5', '1e2', '101', '999', '9'.repeat(5000), 'four']) {
    assert.equal(parseServings(bad), null, bad.slice(0, 10));
  }
  assert.equal(dayError('2026-03-05', TODAY), null);
  assert.equal(dayError('', TODAY), 'Choose a day.');
  assert.match(dayError('0206-03-05', TODAY), /within a year/);
  assert.match(dayError('2036-03-05', TODAY), /within a year/);
  assert.equal(dayError('2020-03-05', TODAY, '2020-03-05'), null, 'the day it already has');
});

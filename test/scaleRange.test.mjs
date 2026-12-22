// A range is scaled at both ends: 2-3 cloves of garlic doubled is 4-6 cloves.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseQuantity } from '../src/utils/format.ts';
import { scaleAmount, scaleIngredient } from '../src/utils/scaleIngredient.ts';

test('both ends of a range are scaled, and it stays written as it was', () => {
  const cases = [
    ['2-3', 2, '4-6'], ['1 to 2', 2, '2 to 4'], ['1 or 2', 2, '2 or 4'], ['2 \u2013 3', 2, '4 \u2013 6'], ['1-1 1/2', 2, '2-3'],
    ['1 1/2-2', 2, '3-4'], ['1 1/2 to 2 1/2', 2, '3 to 5'], ['1/2-3/4', 2, '1-1 1/2'], ['0.5-1.5', 2, '1-3'],
    ['2-3', 0.5, '1-1 1/2'], ['1-2', 0.5, '1/2-1'], ['2-3', 1, '2-3'],
  ];
  for (const [amount, factor, shown] of cases) assert.equal(scaleAmount(amount, factor), shown, `${amount} x ${factor}`);
});

test('an upper end of up to four times the lower one is a range, more is not', () => {
  assert.equal(scaleAmount('1-4', 2), '2-8');
  assert.deepEqual(scaleIngredient({ amount: '1-5', unit: '', item: 'chilies' }, 2), { amount: '1-5', item: 'chilies', unscaled: true });
});

test('ends that come out the same are shown once', () => {
  assert.equal(scaleAmount('10-10.1', 0.3), '3');
  assert.equal(scaleAmount('1 to 1.01', 0.5), '1/2');
});

test('each end is within 2% of the true one', () => {
  const values = ['1/8', '1/4', '1/3', '1/2', '2/3', '3/4', '1', '1 1/4', '1 1/2', '2', '2 1/2', '3', '4', '6', '10', '100', '250'];
  const wrong = [];
  let checked = 0;
  for (let from = 1; from <= 12; from++) {
    for (let to = 1; to <= 100; to++) {
      if (from === to) continue;
      const factor = to / from;
      for (let i = 0; i + 1 < values.length; i++) {
        const [low, high] = [values[i], values[i + 1]];
        if (parseQuantity(high) > parseQuantity(low) * 4) continue;
        const shown = scaleAmount(`${low}-${high}`, factor).split('-');
        for (const [end, text] of [[low, shown[0]], [high, shown.at(-1)]]) {
          const exact = parseQuantity(end) * factor;
          checked++;
          if (!(Math.abs((parseQuantity(text) ?? NaN) - exact) <= exact * 0.0201)) wrong.push([low, high, factor, shown]);
        }
      }
    }
  }
  assert.ok(checked > 10_000, String(checked));
  assert.deepEqual(wrong.slice(0, 5), []);
});

test('what is not a range stays as it is and is said not to be scaled', () => {
  const texts = [
    '3-2', '2-2', '2-', '-3', '2--3', '1-2-3', '2-x', '2 3', '0-2', '1/0-2', '1-2/0', '1 - 14', '2-3 or so', '1 -1/2', '1 - 1/2', '3-3/2', `1-${'9'.repeat(400)}`,
  ];
  for (const amount of texts) {
    assert.equal(scaleAmount(amount, 2), amount, amount);
    assert.equal(scaleIngredient({ amount, unit: 'cup', item: 'flour' }, 2).unscaled, true, amount);
  }
});

test('a mixed number is one amount, not a range', () => {
  assert.equal(scaleAmount('1 1/2', 2), '3');
  // 1 to a half would run backwards, so a whole number, a hyphen and a proper fraction is 1 1/2.
  assert.equal(scaleAmount('1-1/2', 2), '3');
  assert.equal(scaleAmount('2-3/4', 2), '5 1/2');
  assert.equal(scaleIngredient({ amount: '1-1/2', unit: 'cups', item: 'flour' }, 2).unscaled, false);
});

test('a scaled range gets no remark, but a second measure beside it does', () => {
  assert.deepEqual(scaleIngredient({ amount: '2-3', unit: 'cloves', item: 'garlic' }, 2), { amount: '4-6', item: 'garlic', unscaled: false });
  assert.deepEqual(scaleIngredient({ amount: '1-2', unit: 'cups', item: '(240 ml) milk' }, 2), { amount: '2-4', item: '(240 ml) milk', unscaled: true });
  assert.deepEqual(scaleIngredient({ amount: '1-2', unit: '', item: '(14 oz) cans beans' }, 2), { amount: '2-4', item: '(14 oz) cans beans', unscaled: false });
});

test('parseQuantity still reads single amounts only', () => {
  for (const text of ['2-3', '1 to 2', '1-1 1/2', '1-1/2']) assert.equal(parseQuantity(text), null, text);
});

test('long hostile amounts stay fast', () => {
  for (const unit of ['1', '1 ', '1-', '-', ' ', '1/', ' to ', '1 to ', '.', '1.']) {
    const started = performance.now();
    scaleAmount(`1${unit.repeat(200_000)}x`, 2);
    const took = performance.now() - started;
    assert.ok(took < 2000, `${JSON.stringify(unit)} took ${Math.round(took)} ms`);
  }
});

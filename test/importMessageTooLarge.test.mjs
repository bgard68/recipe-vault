// The import message names the recipes that were too large. A backup may hold thousands of them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importMessage } from '../src/utils/importMessage.ts';
import { importEntries } from '../src/utils/importPlan.ts';

const messageFor = (count) => {
  const tooLarge = importEntries(Array.from({ length: count }, (_, i) => ({ title: `T${i + 1}` })));
  return importMessage({ total: count + 1, imported: 1, droppedLinks: 0, tooLarge, failure: null });
};

test('up to ten places are listed after the three titles', () => {
  assert.ok(
    messageFor(13).includes(
      '"T1", "T2", "T3" and 10 more (Recipe 4, Recipe 5, Recipe 6, Recipe 7, Recipe 8, Recipe 9, Recipe 10, Recipe 11, Recipe 12, Recipe 13).'
    )
  );
});

test('they are named in file order, whichever was found too large first', () => {
  const [a, b] = importEntries([{ title: 'A' }, { title: 'B' }]);
  const message = importMessage({ total: 3, imported: 1, droppedLinks: 0, tooLarge: [b, a], failure: null });
  assert.ok(message.includes('Too large to import: "A", "B".'), message);
});

test('beyond that the rest are counted, so the message stays short', () => {
  assert.ok(messageFor(14).includes(' and 11 more (Recipe 4, '));
  assert.ok(messageFor(14).includes('Recipe 13, and 1 further on in the file).'));
  const message = messageFor(5000);
  assert.ok(message.includes(' and 4997 more (Recipe 4, '), message.slice(0, 200));
  assert.ok(message.includes('Recipe 13, and 4987 further on in the file).'));
  assert.ok(message.length < 600, String(message.length));
});

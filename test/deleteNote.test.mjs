// What the question before a delete says of the demo, and that nothing is said while it is not known.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, renderHook } from '@testing-library/react';
import { DEMO_RECIPES } from '../src/data/demoRecipes.ts';
import { useRecipeInDemo } from '../src/hooks/useRecipeInDemo.ts';
import { deleteNote, deleteNoteInDemo } from '../src/utils/deletedMessages.ts';
import { placeInDemo } from '../src/utils/demoLinks.ts';

afterEach(cleanup);

const S = DEMO_RECIPES[0].id;
const LINE = deleteNote(false);
const recipe = { id: 'r1', title: 'Soup', notes: '' };
const link = (more) => ({ builtInId: S, recipeId: 'r1', hidden: false, copiedPhoto: null, keepBoth: [], ...more });
const known = (more) => ({ recipes: [recipe], builtIns: [], publications: [], ...more });
const noteFor = (more) => deleteNoteInDemo(LINE, placeInDemo('r1', known(more)));

test('one of the owner’s own that is in the demo also leaves it', () => {
  assert.equal(noteFor({ publications: [{ recipeId: 'r1', inDemo: true }] }), `${LINE} It also leaves the demo.`);
});

test('one that stands for a recipe of the app gives its place back, edited or not', () => {
  const back = `${LINE} The demo then shows the app's own version again.`;
  assert.equal(noteFor({ builtIns: [link()] }), back);
  assert.equal(noteFor({ builtIns: [link()], publications: [{ recipeId: 'r1', inDemo: true }] }), back);
});

test('one that is turned off, or only for new accounts, or not public changes nothing in the demo', () => {
  assert.equal(noteFor({ builtIns: [link({ hidden: true })] }), LINE);
  assert.equal(noteFor({ publications: [{ recipeId: 'r1', inDemo: false, forNewAccounts: true }] }), LINE);
  assert.equal(noteFor({}), LINE);
});

test('while it is not known, and for anybody but the owner, only the ordinary line is there', () => {
  assert.equal(deleteNoteInDemo(LINE, null), LINE);
  const noteOf = (canPublish, placeOf) => {
    const options = { manageDemo: { canPublish, demo: { placeOf } }, bar: {}, captureSession: () => () => true, notify: () => undefined };
    return renderHook(() => useRecipeInDemo(options)).result.current.deleteNote(LINE, recipe);
  };
  assert.equal(noteOf(true, () => null), LINE);
  assert.equal(noteOf(false, () => ({ inDemo: true })), LINE);
  assert.notEqual(noteOf(true, () => ({ inDemo: true })), LINE);
});

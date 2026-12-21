// Delete-all must wait for every write that could bring a recipe back. The hook tests drive
// writesInFlight by hand, so these pin the other half: the five flags, and App.tsx passing each
// one from the hook that owns it. Dropping any one of them fails here: npm test.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import { anyWriteInFlight } from '../src/utils/writesInFlight.ts';

const FLAGS = ['saving', 'resolving', 'duplicating', 'importing', 'restoringSamples'];
const allFalse = () => Object.fromEntries(FLAGS.map((flag) => [flag, false]));

test('anyWriteInFlight is true when any one write is in flight', () => {
  for (const flag of FLAGS) {
    assert.equal(anyWriteInFlight({ ...allFalse(), [flag]: true }), true, `${flag} alone did not hold back delete-all`);
  }
});

test('anyWriteInFlight is false when no write is in flight', () => {
  assert.equal(anyWriteInFlight(allFalse()), false);
});

/** In App.tsx: each flag, as the expression App passes for it, and the hook that owns it. */
const EXPECTED_WIRING = {
  saving: { expression: 'mutations.saving', hook: 'useRecipeMutations' },
  resolving: { expression: 'mutations.resolving', hook: 'useRecipeMutations' },
  duplicating: { expression: 'mutations.duplicating', hook: 'useRecipeMutations' },
  importing: { expression: 'importExport.importing', hook: 'useImportExport' },
  restoringSamples: { expression: 'restore.restoringSamples', hook: 'useRestoreSamples' },
};

const calleeName = (node) => (ts.isCallExpression(node) && ts.isIdentifier(node.expression) ? node.expression.text : null);

function findAll(root, predicate) {
  const found = [];
  const visit = (node) => {
    if (predicate(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

/** For App.tsx source: the flags passed to anyWriteInFlight, and the hook each variable comes from. */
function appWiring(text) {
  const source = ts.createSourceFile('App.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const deleteAllCalls = findAll(source, (node) => calleeName(node) === 'useDeleteAllData');
  assert.equal(deleteAllCalls.length, 1, 'App.tsx should call useDeleteAllData once');
  const options = deleteAllCalls[0].arguments[0];
  assert.ok(options && ts.isObjectLiteralExpression(options), 'useDeleteAllData should be given an object literal');
  const property = options.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(source) === 'writesInFlight');
  assert.ok(property, 'useDeleteAllData should be given writesInFlight');
  const call = property.initializer;
  assert.equal(calleeName(call), 'anyWriteInFlight', 'writesInFlight should be anyWriteInFlight({...})');
  const flags = call.arguments[0];
  assert.ok(flags && ts.isObjectLiteralExpression(flags), 'anyWriteInFlight should be given an object literal');
  const passed = Object.fromEntries(
    flags.properties.map((p) => [p.name.getText(source), ts.isPropertyAssignment(p) ? p.initializer.getText(source) : p.getText(source)])
  );
  const hookOf = Object.fromEntries(
    findAll(source, (node) => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
      .map((d) => [d.name.text, calleeName(d.initializer)])
  );
  return { passed, hookOf };
}

/** Throws unless the source passes all five flags, each from the hook that owns it. */
function assertWiring(text) {
  const { passed, hookOf } = appWiring(text);
  assert.deepEqual(
    passed,
    Object.fromEntries(Object.entries(EXPECTED_WIRING).map(([flag, { expression }]) => [flag, expression]))
  );
  for (const { expression, hook } of Object.values(EXPECTED_WIRING)) {
    const variable = expression.split('.')[0];
    assert.equal(hookOf[variable], hook, `${variable} should come from ${hook}()`);
  }
}

test('App.tsx holds delete-all back on all five writes, each read from the hook that owns it', () => {
  assertWiring(readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8'));
});

test('the App.tsx wiring check rejects a dropped flag, a constant, or the wrong hook', () => {
  const ALL = Object.entries(EXPECTED_WIRING).map(([flag, { expression }]) => `${flag}: ${expression}`).join(', ');
  const app = (flags, restoreHook = 'useRestoreSamples') => `
    const mutations = useRecipeMutations(ctx);
    const restore = ${restoreHook}(ctx);
    const importExport = useImportExport(opts);
    const deleteAll = useDeleteAllData({ ...ctx, writesInFlight: anyWriteInFlight({ ${flags} }) });`;
  assertWiring(app(ALL));
  assert.throws(() => assertWiring(app(ALL.replace('duplicating: mutations.duplicating, ', ''))));
  assert.throws(() => assertWiring(app(ALL.replace('importing: importExport.importing', 'importing: false'))));
  assert.throws(() => assertWiring(app(ALL, 'useRecipeMutations')));
});

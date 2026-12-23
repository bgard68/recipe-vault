// useUserDocument through useMealPlan and useShoppingList: saving, conflicts, lost answers,
// failures, the end of a session and deleting data, against a scripted API that keeps the
// contract's version rules. Timers are mocked, so nothing here waits for real time.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { act, cleanup, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { setCurrentSession } from '../src/api/authSessionStore.ts';
import { replaceKitchenDependenciesForTests } from '../src/api/kitchenApi.ts';
import { useKitchen } from '../src/hooks/useKitchen.ts';
import { useMealPlan } from '../src/hooks/useMealPlan.ts';
import { useShoppingList } from '../src/hooks/useShoppingList.ts';
import { deleteWithDocuments } from '../src/hooks/useUserDocument.ts';
import { addEntry as addPlanned } from '../src/utils/mealPlan.ts';
import { addItem, addRecipesToList } from '../src/utils/shoppingList.ts';

const LIST = '/api/shopping-list';
const PLAN = '/api/meal-plan';
const item = (id, fields = {}) => ({ id, amount: '', unit: '', item: id, checked: false, sources: [], ...fields });
const entry = (id) => ({ id, date: '2026-12-24', recipeId: 'r1', title: 'Soup', servings: 4 });
const add = (id, fields) => (list) =>
  list.items.some((i) => i.id === id) ? list : { items: [...list.items, item(id, fields)] };
const check = (id, checked = true) => (list) => ({ items: list.items.map((i) => (i.id === id ? { ...i, checked } : i)) });
const addEntry = (id) => (plan) =>
  plan.entries.some((e) => e.id === id) ? plan : { entries: [...plan.entries, entry(id)] };
const ids = (doc) => (doc.items ?? doc.entries).map((row) => row.id);

/** The API: one document per path, a new version per save. `script` answers a request instead. */
function scriptedApi() {
  const docs = new Map();
  let version = 0;
  const api = {
    requests: [],
    tokens: [],
    script: null,
    doc: (path) => docs.get(path)?.body ?? null,
    /** Another device saves. */
    save: (path, body) => docs.set(path, { body, etag: `"v${++version}"` }),
    remove: (path) => docs.delete(path),
    of: (method, path = LIST) => api.requests.filter((r) => r.method === method && r.path === path),
    /** What the server does with a request. */
    handle({ method, path, body, ifMatch }) {
      const stored = docs.get(path);
      const etag = stored?.etag ?? '"none"';
      const empty = path === LIST ? { items: [] } : { entries: [] };
      if (method === 'GET') return reply(200, stored?.body ?? empty, etag);
      if (!isComplete(path, body)) return reply(400, { error: 'Item 1 amount must be text.' });
      if (ifMatch !== etag) return reply(412, { error: 'Changed since.' }, etag);
      api.save(path, body);
      return reply(200, body, docs.get(path).etag);
    },
  };
  return api;
}

// As KitchenInputMapper and the builders do: nothing that is missing is filled in.
const FIELDS = {
  id: 'string', amount: 'string', unit: 'string', item: 'string', checked: 'boolean',
  date: 'string', recipeId: 'string', title: 'string', servings: 'number',
};
const isComplete = (path, body) => {
  const rows = path === LIST ? body?.items : body?.entries;
  const names = path === LIST ? ['id', 'amount', 'unit', 'item', 'checked'] : ['id', 'date', 'recipeId', 'title', 'servings'];
  return (
    Array.isArray(rows) &&
    rows.every((row) => names.every((n) => typeof row[n] === FIELDS[n]) && (path !== LIST || Array.isArray(row.sources)))
  );
};

const reply = (status, body, etag) => new Response(JSON.stringify(body), { status, headers: etag ? { ETag: etag } : {} });
const offline = () => Promise.reject(new TypeError('Failed to fetch'));

function held() {
  let open;
  const gate = new Promise((resolve) => {
    open = resolve;
  });
  return { gate, open };
}

let api;
let restore;
let errors;
let hidden;
const realError = console.error;

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  api = scriptedApi();
  errors = [];
  console.error = (...args) => errors.push(args.map(String).join(' '));
  hidden = false;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  restore = replaceKitchenDependenciesForTests({
    getToken: async () => 'token',
    retry: {
      fetch: async (path, init) => {
        const request = {
          path,
          method: init.method,
          ifMatch: new Headers(init.headers).get('If-Match'),
          body: init.body ? JSON.parse(init.body) : null,
        };
        api.requests.push(request);
        return (await api.script?.(request)) ?? api.handle(request);
      },
      sleep: async () => undefined,
      random: () => 0,
    },
  });
});
afterEach(() => {
  cleanup();
  restore();
  setCurrentSession(null);
  localStorage.clear();
  console.error = realError;
  mock.timers.reset();
});

const settle = () =>
  act(async () => {
    for (let i = 0; i < 40; i++) await nextTurn();
  });
const wait = async (ms) => {
  act(() => mock.timers.tick(ms));
  await settle();
};
/** Answers the next requests of the method with these, one each; the API answers again after them. */
const scriptFor = (method, answers) => {
  const left = [...answers];
  api.script = (request) => (request.method === method && left.length > 0 ? left.shift()(request) : null);
};
const setHidden = (value) => {
  hidden = value;
  act(() => document.dispatchEvent(new window.Event('visibilitychange')));
};

/** The session part of useSession, with both documents on one page, as in App.tsx. */
async function open({ storage = 'cosmos', list = true, plan = false, strict = false } = {}) {
  let generation = 0;
  let expired = 0;
  const auth = {
    captureSession: () => {
      const started = generation;
      return () => started === generation;
    },
    expireSession: () => {
      expired += 1;
      app.signOut();
    },
  };
  const values = [];
  const sessionOf = (userId) => ({ userId, storage, displayName: userId, email: '', provider: 'entra-external-id', tokenExpiresAt: null });
  setCurrentSession(sessionOf('alice'));
  let props = { session: sessionOf('alice'), list, plan };
  const { result, rerender, unmount } = renderHook(
    (p) => {
      const documents = {
        list: useShoppingList({ ...auth, session: p.session }, p.list),
        plan: useMealPlan({ ...auth, session: p.session }, p.plan),
      };
      values.push({ user: p.session?.userId ?? null, ids: ids(documents.list.value) });
      return documents;
    },
    { initialProps: props, wrapper: strict ? StrictMode : undefined }
  );
  const show = (changes) => {
    props = { ...props, ...changes };
    rerender(props);
  };
  const app = {
    get list() {
      return result.current.list;
    },
    get plan() {
      return result.current.plan;
    },
    values,
    expired: () => expired,
    show: (changes) => act(() => show(changes)),
    change: (change) => act(() => result.current.list.update(change)),
    /** The app's own session ends, before the API's and before React shows it. */
    endAppSession: () => {
      generation += 1;
    },
    signOut: () => {
      generation += 1;
      setCurrentSession(null);
      show({ session: null });
    },
    signInAs: (userId) => {
      generation += 1;
      setCurrentSession(sessionOf(userId));
      show({ session: sessionOf(userId) });
    },
    unmount,
  };
  await settle();
  return app;
}

// ---- Loading ----

test('a document is loaded when a view first needs it, once, and not at sign-in', async () => {
  api.save(LIST, { items: [item('a')] });
  const app = await open({ list: false });
  assert.equal(api.requests.length, 0);
  assert.equal(app.list.status, 'loading');
  app.show({ list: true });
  await settle();
  assert.equal(app.list.status, 'ready');
  assert.deepEqual(ids(app.list.value), ['a']);
  app.show({ list: false });
  app.show({ list: true });
  await settle();
  assert.equal(api.requests.length, 1);
  assert.equal(api.of('GET', PLAN).length, 0);
});

test('a view opened again after five minutes reads the document again', async () => {
  const app = await open();
  app.show({ list: false });
  await wait(5 * 60_000);
  api.save(LIST, { items: [item('phone')] });
  app.show({ list: true });
  await settle();
  assert.deepEqual(ids(app.list.value), ['phone']);
});

test('it works when React runs effects twice (StrictMode)', async () => {
  const app = await open({ strict: true });
  app.change(add('a'));
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['a']);
  assert.equal(app.list.saving, false);
});

test('a failed load says so, keeps the stored document safe, and reload tries again', async () => {
  api.save(LIST, { items: [item('a')] });
  scriptFor('GET', [() => reply(500, { error: 'Broken.' })]);
  const app = await open();
  assert.equal(app.list.status, 'failed');
  assert.match(app.list.problem, /Could not load the shopping list\. Broken\./);
  act(() => app.list.reload());
  await settle();
  assert.equal(app.list.status, 'ready');
  assert.equal(app.list.problem, null);
});

test('a change made before the document was read is applied to it, not saved over it', async () => {
  api.save(LIST, { items: [item('stored')] });
  const app = await open({ list: false });
  app.change(add('new'));
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['stored', 'new']);
  assert.deepEqual(ids(app.list.value), ['stored', 'new']);
});

test('a change made while the first load fails is kept and saved later', async () => {
  api.save(LIST, { items: [item('stored')] });
  api.script = offline;
  const app = await open();
  app.change(add('new'));
  await wait(1000);
  assert.match(app.list.problem, /not saved.*could not be reached/);
  api.script = null;
  await wait(60_000);
  assert.deepEqual(ids(api.doc(LIST)), ['stored', 'new']);
  assert.equal(app.list.problem, null);
});

// ---- Saving ----

test('changes show at once and go out together a second after the last one', async () => {
  const app = await open();
  app.change(add('a'));
  await wait(900);
  app.change(add('b'));
  assert.deepEqual(ids(app.list.value), ['a', 'b']);
  assert.equal(app.list.saving, true);
  await wait(900);
  assert.equal(api.of('PUT').length, 0);
  await wait(100);
  assert.equal(api.of('PUT').length, 1);
  assert.equal(api.of('PUT')[0].ifMatch, '"none"');
  assert.deepEqual(ids(api.doc(LIST)), ['a', 'b']);
  assert.equal(app.list.saving, false);
});

test('one save at a time: changes made meanwhile go in the next, with the new version', async () => {
  const app = await open();
  const { gate, open: finish } = held();
  scriptFor('PUT', [() => gate]);
  app.change(add('a'));
  await wait(1000);
  app.change(add('b'));
  await wait(5000);
  assert.equal(api.of('PUT').length, 1, 'the second waits for the first');
  assert.deepEqual(ids(app.list.value), ['a', 'b']);
  finish();
  await settle();
  const puts = api.of('PUT');
  assert.equal(puts.length, 2);
  assert.equal(puts[1].ifMatch, '"v1"');
  assert.deepEqual(ids(api.doc(LIST)), ['a', 'b']);
});

test('changes that cancel out send nothing', async () => {
  const app = await open();
  app.change(add('a'));
  app.change(() => ({ items: [] }));
  await wait(1000);
  assert.equal(api.of('PUT').length, 0);
  assert.equal(app.list.saving, false);
});

for (const [name, leave] of [
  ['the page is hidden', () => setHidden(true)],
  ['the page is closed', () => act(() => window.dispatchEvent(new window.Event('pagehide')))],
  ['the view is left', (app) => app.show({ list: false })],
  ['the app is taken down', (app) => app.unmount()],
]) {
  test(`an unsaved change goes out at once when ${name}`, async () => {
    const app = await open();
    app.change(add('a'));
    leave(app);
    await settle();
    assert.deepEqual(ids(api.doc(LIST)), ['a']);
    await wait(60_000);
    assert.equal(api.of('PUT').length, 1);
  });
}

test('a change made with no view open goes out too when the app is taken down', async () => {
  const app = await open({ list: false });
  app.change(add('a'));
  await settle();
  app.unmount();
  await settle();
  assert.deepEqual(ids(api.doc(LIST)), ['a']);
});

test('saveNow waits for the save, but not longer than it was told', async () => {
  const app = await open();
  app.change(add('a'));
  let saved;
  await act(async () => {
    saved = await app.list.saveNow(3000);
  });
  assert.equal(saved, true);
  assert.deepEqual(ids(api.doc(LIST)), ['a']);

  const { gate, open: finish } = held();
  scriptFor('PUT', [() => gate]);
  app.change(add('b'));
  const late = app.list.saveNow(3000);
  await settle();
  await wait(3000);
  assert.equal(await late, false);
  finish();
  await settle();
});

// ---- What a change must be ----

test('a change that does something to its own result is refused as a mistake in the code', async () => {
  api.save(LIST, { items: [item('eggs', { amount: '2' })] });
  const app = await open();
  let n = 0;
  const twice = (list) => ({ items: list.items.map((i) => ({ ...i, amount: String(Number(i.amount) + 2) })) });
  const flip = (list) => ({ items: list.items.map((i) => ({ ...i, checked: !i.checked })) });
  const newIdInside = (list) => ({ items: [...list.items, item(`n${n++}`)] });
  for (const bad of [twice, flip, newIdInside]) {
    assert.throws(() => app.list.update(bad), /applied again/);
  }
  assert.throws(() => app.list.update((list) => (list.items.push(item('x')), list)), TypeError);
  await wait(2000);
  assert.equal(api.of('PUT').length, 0);
  assert.equal(app.list.value.items[0].amount, '2');
  app.change(add('a'));
  assert.throws(() => app.list.value.items.push(item('x')), TypeError, 'a changed document is frozen too');
});

test('a change over a limit is not made, and the reason is shown until the next change', async () => {
  const app = await open();
  app.change(add('a', { item: 'x'.repeat(301) }));
  assert.match(app.list.problem, /too long/);
  assert.deepEqual(app.list.value.items, []);
  app.change(add('b'));
  assert.equal(app.list.problem, null);
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['b']);
});

// ---- Conflicts and lost answers ----

test('after a 412 the changes are made again, in order, on their version', async () => {
  api.save(LIST, { items: [item('a'), item('b')] });
  const app = await open();
  api.save(LIST, { items: [item('b'), item('theirs')] });
  app.change(add('mine'));
  app.change(check('mine'));
  app.change(check('b'));
  await wait(1000);
  assert.deepEqual(
    api.doc(LIST).items.map((i) => [i.id, i.checked]),
    [['b', true], ['theirs', false], ['mine', true]]
  );
  assert.deepEqual(app.list.value, api.doc(LIST));
  assert.equal(app.list.problem, null);
});

test('a document deleted elsewhere is a conflict too, and the change is saved on an empty one', async () => {
  api.save(LIST, { items: [item('a')] });
  const app = await open();
  api.remove(LIST);
  app.change(add('b'));
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['b']);
});

test('endless conflicts stop after five tries and are reported; the change is kept', async () => {
  const app = await open();
  let n = 0;
  api.script = ({ method }) => (method === 'PUT' ? (api.save(LIST, { items: [item(`other${n++}`)] }), null) : null);
  app.change(add('mine'));
  await wait(1000);
  assert.equal(api.of('PUT').length, 5);
  assert.match(app.list.problem, /not saved.*keeps being changed/);
  assert.ok(ids(app.list.value).includes('mine'));
  assert.equal(app.list.saving, true);
  api.script = null;
  await wait(5000);
  assert.ok(ids(api.doc(LIST)).includes('mine'));
  assert.equal(app.list.problem, null);
});

test('conflicts without end are tried again after a growing wait', async () => {
  const app = await open();
  let n = 0;
  api.script = ({ method }) => (method === 'PUT' ? (api.save(LIST, { items: [item(`other${n++}`)] }), null) : null);
  app.change(add('mine'));
  await wait(1000);
  assert.equal(api.of('PUT').length, 5);
  await wait(5000);
  assert.equal(api.of('PUT').length, 10);
  await wait(9999);
  assert.equal(api.of('PUT').length, 10, 'reading their version is no success');
  await wait(1);
  assert.equal(api.of('PUT').length, 15);
});

test('a change that fails or does not fit on their version is dropped with a notice, not silently', async () => {
  api.save(LIST, { items: [item('a')] });
  const app = await open();
  const rename = (list) => {
    const at = list.items.findIndex((i) => i.id === 'a');
    const items = [...list.items];
    items[at] = { ...items[at], item: 'renamed', id: list.items[at].id };
    return { items };
  };
  app.change(rename);
  app.change(add('b'));
  api.save(LIST, { items: [] });
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['b']);
  assert.match(app.list.problem, /changed elsewhere, and one of your changes was not kept/);

  api.save(LIST, { items: Array.from({ length: 300 }, (_, i) => item(`i${i}`)) });
  app.change(add('c'));
  await wait(1000);
  assert.equal(api.doc(LIST).items.length, 300);
  assert.equal(app.list.problem, 'The shopping list is full, so this was not added: c.');
});

const EGGS = { recipe: { id: 'r', title: 'Cake', ingredients: [{ id: 'x', amount: '2', unit: '', item: 'eggs' }] }, factor: 1 };
const addEggs = (list) => addRecipesToList(list, [EGGS], 'addition-1').list;
const eggs = () => api.doc(LIST).items.filter((i) => i.item === 'eggs').map((i) => i.amount);
/** The save is stored and its answer lost. */
const lost = (request) => (api.handle(request), offline());

test('a save whose answer was lost, nothing else changed: 2 eggs stay 2 and nothing more is saved', async () => {
  const app = await open();
  scriptFor('PUT', [lost]);
  app.change(addEggs);
  await wait(1000);
  assert.deepEqual(eggs(), ['2']);
  assert.equal(api.of('PUT').length, 2, 'the lost one and its resend, which got the 412');
  assert.equal(app.list.saving, false);
  assert.equal(app.list.problem, null);
});

test('a save whose answer was lost, then a save by another device: still 2 eggs, and theirs is kept', async () => {
  const app = await open();
  const { gate, open: finish } = held();
  scriptFor('PUT', [
    async (request) => {
      api.handle(request);
      await gate;
      throw new TypeError('Failed to fetch');
    },
  ]);
  app.change(addEggs);
  await wait(1000);
  api.save(LIST, { items: [...api.doc(LIST).items, item('milk')] });
  finish();
  await settle();
  assert.deepEqual(eggs(), ['2']);
  assert.ok(ids(api.doc(LIST)).includes('milk'));
  assert.deepEqual(app.list.value, api.doc(LIST));
  assert.equal(app.list.saving, false);
});

test('what equals the sent document is known as saved, even when the change would not know it', async () => {
  // Safe on its own result when made, but not once the row was renamed by the next change.
  const app = await open();
  const addMilk = (list) => (list.items.some((i) => i.item === 'milk') ? list : { items: [...list.items, item('m1', { item: 'milk' })] });
  const rename = (list) => ({ items: list.items.map((i) => (i.item === 'milk' ? { ...i, id: 'm2', item: 'oat milk' } : i)) });
  scriptFor('PUT', [lost]);
  app.change(addMilk);
  app.change(rename);
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['m2']);
});

for (const [status, resent] of [
  [500, 500],
  [503, 503],
  // The rate limiter refuses the resend, which says nothing about the first try.
  [503, 429],
]) {
  test(`undoing a change that was stored but answered ${status}, then ${resent}, is still saved`, async () => {
    api.save(LIST, { items: [item('a')] });
    const app = await open();
    let first = true;
    api.script = (request) => {
      if (!first) return reply(resent, { error: 'Not now.' });
      first = false;
      api.handle(request);
      return reply(status, { error: 'Broken.' });
    };
    app.change(check('a'));
    await wait(1000);
    assert.equal(api.doc(LIST).items[0].checked, true);
    app.change(check('a', false));
    api.script = null;
    await wait(60_000);
    assert.equal(api.doc(LIST).items[0].checked, false);
  });
}

test('undoing a change whose save got no answer is still saved', async () => {
  api.save(LIST, { items: [item('a')] });
  const app = await open();
  // Stored, but this attempt and every resend look like no answer.
  let first = true;
  api.script = (request) => {
    if (request.method === 'PUT' && first) api.handle(request);
    first = false;
    return offline();
  };
  app.change(check('a'));
  await wait(1000);
  assert.equal(api.doc(LIST).items[0].checked, true);
  app.change(check('a', false));
  api.script = null;
  await wait(60_000);
  assert.equal(api.doc(LIST).items[0].checked, false);
  assert.equal(app.list.saving, false);
});

// ---- A document that somebody else filled ----

const things = (count) => Array.from({ length: count }, (_, i) => item(`i${i}`));

test('items typed while another device filled the list are named, and saveNow does not call them saved', async () => {
  api.save(LIST, { items: things(299) });
  const app = await open();
  app.change(addItem(item('m', { item: 'milk' })));
  api.save(LIST, { items: things(300) });
  let saved;
  await act(async () => {
    saved = await app.list.saveNow(3000);
  });
  assert.equal(saved, false);
  assert.equal(app.list.problem, 'The shopping list is full, so this was not added: milk.');
  assert.deepEqual(app.list.value, api.doc(LIST));
  assert.equal(app.list.saving, false);

  app.change((list) => ({ items: list.items.filter((i) => i.id !== 'i0') }));
  assert.equal(app.list.problem, null, 'shown until the next change');
  app.change(addItem(item('m2', { item: 'milk' })));
  await act(async () => {
    saved = await app.list.saveNow(3000);
  });
  assert.equal(saved, true);
});

test('the same for the meal plan', async () => {
  const entries = Array.from({ length: 200 }, (_, i) => entry(`e${i}`));
  api.save(PLAN, { entries: entries.slice(1) });
  const app = await open({ plan: true });
  act(() => app.plan.update((plan) => addPlanned(plan, { ...entry('new'), title: 'Pie' }, '2026-12-22').plan));
  api.save(PLAN, { entries });
  await wait(1000);
  assert.equal(app.plan.problem, 'The meal plan is full, so this was not added: Pie.');
});

const planned = (count) => Array.from({ length: count }, (_, i) => entry(`e${i}`));
const old = { ...entry('old'), date: '2026-06-01' };
const addNew = (plan) => addPlanned(plan, entry('new'), '2026-12-22').plan;
const OLD_ONE_REMOVED = 'The plan was full, so 1 recipe planned more than 8 weeks ago was removed.';

test('an old planned recipe removed because another device filled the plan is told, also after a second conflict', async () => {
  api.save(PLAN, { entries: [old, ...planned(198)] });
  const app = await open({ plan: true });
  act(() => app.plan.update(addNew));
  assert.ok(ids(app.plan.value).includes('old'), 'there was room for both');

  const theirs = [old, ...planned(199)];
  const saveTheirs = (servings) => (request) => {
    api.save(PLAN, { entries: theirs.map((e) => (e.id === 'e0' ? { ...e, servings } : e)) });
    return api.handle(request);
  };
  scriptFor('PUT', [saveTheirs(5), saveTheirs(6)]);
  let saved;
  await act(async () => {
    saved = await app.plan.saveNow(3000);
  });
  assert.equal(api.of('PUT', PLAN).length, 3);
  assert.deepEqual(ids(api.doc(PLAN)), [...ids({ entries: planned(199) }), 'new']);
  assert.equal(app.plan.problem, OLD_ONE_REMOVED);
  assert.equal(saved, false, 'so that signing out shows it first');
});

test('an old planned recipe whose removal was told when it was made is not told again after a conflict', async () => {
  api.save(PLAN, { entries: [old, ...planned(199)] });
  const app = await open({ plan: true });
  act(() => app.plan.update(addNew));
  assert.ok(!ids(app.plan.value).includes('old'));
  api.save(PLAN, { entries: [old, ...planned(198), { ...entry('e198'), servings: 9 }] });
  await wait(1000);
  assert.deepEqual(ids(api.doc(PLAN)), [...ids({ entries: planned(199) }), 'new']);
  assert.equal(app.plan.problem, null);
});

test('one more old planned recipe, removed when stored changes are made again, is told', async () => {
  const older = { ...old, id: 'older', date: '2026-05-01' };
  api.save(PLAN, { entries: [older, old, ...planned(198)] });
  const app = await open({ plan: true });
  act(() => app.plan.update(addNew));
  act(() => app.plan.update((plan) => ({ entries: plan.entries.filter((e) => e.id !== 'new') })));
  act(() => app.plan.update((plan) => addPlanned(plan, entry('newer'), '2026-12-22').plan));
  // Stored, but the answer is lost, and another device saves before the next try.
  scriptFor('PUT', [
    async (request) => {
      api.handle(request);
      api.save(PLAN, { entries: api.doc(PLAN).entries.map((e) => (e.id === 'e0' ? { ...e, servings: 7 } : e)) });
      return offline();
    },
  ]);
  await wait(1000);
  await wait(60_000);
  assert.deepEqual(ids(api.doc(PLAN)), [...ids({ entries: planned(198) }), 'newer']);
  assert.equal(app.plan.problem, OLD_ONE_REMOVED);
});

test('an old planned recipe that another device added and this one never saw is told when it is removed', async () => {
  api.save(PLAN, { entries: planned(198) });
  const app = await open({ plan: true });
  act(() => app.plan.update(addNew));
  api.save(PLAN, { entries: [old, ...planned(199)] });
  await wait(1000);
  assert.deepEqual(ids(api.doc(PLAN)), [...ids({ entries: planned(199) }), 'new']);
  assert.equal(app.plan.problem, OLD_ONE_REMOVED);
});

test('an old planned recipe that has room again after a second conflict is kept, and nothing is told', async () => {
  api.save(PLAN, { entries: [old, ...planned(198)] });
  const app = await open({ plan: true });
  act(() => app.plan.update(addNew));
  const saveTheirs = (entries) => (request) => {
    api.save(PLAN, { entries });
    return api.handle(request);
  };
  scriptFor('PUT', [saveTheirs([old, ...planned(199)]), saveTheirs([old, ...planned(100)])]);
  await wait(1000);
  assert.deepEqual(ids(api.doc(PLAN)), ['old', ...ids({ entries: planned(100) }), 'new']);
  assert.equal(app.plan.problem, null);
});

test('a planned recipe that the user removed is not told as removed to make room', async () => {
  api.save(PLAN, { entries: [old, ...planned(198)] });
  const app = await open({ plan: true });
  act(() => app.plan.update((plan) => ({ entries: plan.entries.filter((e) => e.id !== 'old') })));
  act(() => app.plan.update(addNew));
  api.save(PLAN, { entries: [old, ...planned(199)] });
  await wait(1000);
  assert.ok(!ids(api.doc(PLAN)).includes('old'));
  assert.equal(app.plan.problem, null);
});

test('a total that takes the place of its lines on the list is not told as a loss after a conflict', async () => {
  const eggs = [item('a', { item: 'eggs', amount: '2' }), item('b', { item: 'eggs', amount: '3' })];
  api.save(LIST, { items: eggs });
  const app = await open();
  const total = (list) =>
    list.items.some((i) => i.id === 'total')
      ? list
      : { items: [...list.items.filter((i) => i.item !== 'eggs'), item('total', { item: 'eggs', amount: '6' })] };
  app.change(total);
  api.save(LIST, { items: [...eggs, item('c', { item: 'eggs', amount: '1' }), item('milk')] });
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['milk', 'total']);
  assert.equal(app.list.problem, null);
});

const nine = {
  recipe: {
    id: 'r9',
    title: 'Stew',
    ingredients: Array.from('abcdefghi', (letter) => ({ id: letter, amount: '', unit: '', item: `food ${letter}` })),
  },
  factor: 1,
};

test('a recipe that fits only in part in the end: the ingredients left out are counted', async () => {
  api.save(LIST, { items: things(200) });
  const app = await open();
  app.change((list) => addRecipesToList(list, [nine], 'addition-9').list);
  api.save(LIST, { items: things(299) });
  await wait(1000);
  assert.equal(api.doc(LIST).items.length, 300);
  assert.equal(
    app.list.problem,
    'The shopping list is full, so 8 items were not added: food b, food c, food d and 5 more.'
  );
});

/** useKitchen, as App uses it, with what it tells the user. */
async function openKitchen(firstView = 'shopping-list') {
  const session = { userId: 'alice', storage: 'cosmos' };
  setCurrentSession(session);
  const told = [];
  const notify = (message) => told.push(message);
  const auth = { session, isDemo: false, captureSession: () => () => true, expireSession: () => told.push('EXPIRED') };
  const { result, rerender } = renderHook(({ view }) => useKitchen({ auth, view, notify }), {
    initialProps: { view: firstView },
  });
  await settle();
  const show = (view) => rerender({ view });
  show('recipes');
  return { told, kitchen: () => result.current, show };
}

test('a recipe said to be added, of which most is left out in the end, is told about again', async () => {
  api.save(LIST, { items: things(200) });
  const { told, kitchen } = await openKitchen();
  act(() => kitchen().addRecipe({ ...nine.recipe, servings: 2 }, 2));
  assert.deepEqual(told, ['Added 9 ingredients for 2 servings to your shopping list.']);
  api.save(LIST, { items: things(299) });
  await wait(1000);
  assert.equal(told.length, 2);
  assert.equal(told[1], 'The shopping list is full, so 8 items were not added: food b, food c, food d and 5 more.');
});

test('what the user removed again is not reported as left out, and the rest is, also when room is left', async () => {
  api.save(LIST, { items: things(200) });
  const app = await open();
  app.change((list) => addRecipesToList(list, [nine], 'addition-9').list);
  app.change((list) => ({ items: list.items.filter((i) => i.item !== 'food a') }));
  api.save(LIST, { items: things(299) });
  await wait(1000);
  assert.equal(app.list.value.items.length, 299);
  assert.match(app.list.problem, /so 8 items were not added: food b, food c, food d and 5 more\.$/);
});

test('a stored item that another device removed is not reported as left out of a full list', async () => {
  api.save(LIST, { items: [item('theirs-to-remove'), ...things(200)] });
  const app = await open();
  app.change(addItem(item('milk')));
  api.save(LIST, { items: things(300) });
  await wait(1000);
  assert.equal(app.list.problem, 'The shopping list is full, so this was not added: milk.');
});

test('rows another device removed are not reported as left out while there is room', async () => {
  const app = await open();
  const { gate, open: finish } = held();
  scriptFor('PUT', [(request) => (api.handle(request), gate.then(offline))]);
  app.change((list) => addRecipesToList(list, [nine], 'addition-9').list);
  await wait(1000);
  api.save(LIST, { items: api.doc(LIST).items.slice(0, 4) });
  finish();
  await settle();
  assert.equal(app.list.value.items.length, 4);
  assert.equal(app.list.problem, null);
});

test('items left out in one try and added in the next are not reported', async () => {
  api.save(LIST, { items: things(200) });
  const app = await open();
  app.change((list) => addRecipesToList(list, [nine], 'addition-9').list);
  api.save(LIST, { items: things(299) });
  let puts = 0;
  api.script = ({ method }) => {
    // Room is made just before the second save.
    if (method === 'PUT' && (puts += 1) === 2) api.save(LIST, { items: things(10) });
    return null;
  };
  await wait(1000);
  assert.equal(app.list.problem, null);
  assert.equal(api.doc(LIST).items.length, 19);
});

test('a failed save and an item left out are both told', async () => {
  api.save(LIST, { items: things(298) });
  const app = await open();
  app.change(add('x'));
  app.change(addItem(item('y')));
  api.save(LIST, { items: [...things(298), item('theirs')] });
  let puts = 0;
  api.script = ({ method }) => (method === 'PUT' && (puts += 1) > 1 ? reply(500, { error: 'Broken.' }) : null);
  await wait(1000);
  assert.equal(
    app.list.problem,
    'The shopping list is full, so this was not added: y. ' +
      'Your last changes to the shopping list are not saved. Broken. The app will try again.'
  );
});

test('adding to a full list is refused at once, with the reason', async () => {
  api.save(LIST, { items: things(300) });
  const app = await open();
  app.change(addItem(item('milk')));
  assert.equal(app.list.problem, 'The shopping list can hold 300 items at most.');
  assert.equal(app.list.saving, false);
});

test('half a character typed by the user is replaced, so it cannot block saving', async () => {
  const app = await open();
  app.change(add('a', { item: 'x\ud83c' }));
  await wait(1000);
  assert.equal(api.doc(LIST).items[0].item, 'x\ufffd');
  assert.equal(app.list.saving, false);
});

// ---- Leaving the page ----

/** Whether the browser would ask before leaving. */
const asks = () => {
  const event = new window.Event('beforeunload', { cancelable: true });
  act(() => void window.dispatchEvent(event));
  return event.defaultPrevented;
};
const longText = 'x'.repeat(290);

test('leaving at once saves a small list without a question', async () => {
  const app = await open();
  assert.equal(asks(), false);
  app.change(add('a'));
  assert.equal(asks(), false);
  await settle();
  assert.deepEqual(ids(api.doc(LIST)), ['a']);
  assert.equal(asks(), false);
});

test('leaving asks while a list too long for that is not saved, and not after', async () => {
  api.save(LIST, { items: Array.from({ length: 250 }, (_, i) => item(`i${i}`, { item: longText })) });
  const app = await open();
  assert.equal(asks(), false, 'nothing to save');
  app.change(check('i0'));
  assert.equal(asks(), true);
  await settle();
  assert.equal(api.doc(LIST).items[0].checked, true);
  assert.equal(asks(), false);
});

test('leaving asks for a change that waits behind another request, or that could not be saved', async () => {
  const app = await open();
  const { gate, open: finish } = held();
  scriptFor('PUT', [(request) => gate.then(() => api.handle(request))]);
  app.change(add('a'));
  await wait(1000);
  assert.equal(asks(), false, 'the save under way has it');
  app.change(add('b'));
  assert.equal(asks(), true);
  finish();
  await settle();
  assert.equal(asks(), false);

  api.script = offline;
  app.change(add('c'));
  await wait(1000);
  assert.equal(asks(), true);
});

test('leaving asks while another version is read after a conflict', async () => {
  const app = await open();
  const { gate, open: finish } = held();
  api.save(LIST, { items: [item('theirs')] });
  scriptFor('GET', [(request) => gate.then(() => api.handle(request))]);
  app.change(add('a'));
  await wait(1000);
  assert.equal(asks(), true, 'the save was refused, and only this page can send the next one');
  finish();
  await settle();
  assert.deepEqual(ids(api.doc(LIST)), ['theirs', 'a']);
  assert.equal(asks(), false);
});

test('leaving the demo asks nothing: its save is done at once', async () => {
  const app = await open({ storage: 'browser-local' });
  app.change(add('a'));
  assert.equal(asks(), false);
  assert.deepEqual(ids(stored('shopping-list')), ['a']);
});

test('leaving asks nothing about the last user after a sign-out', async () => {
  api.script = offline;
  const app = await open();
  app.change(add('a'));
  await wait(1000);
  assert.equal(asks(), true);
  act(() => app.signOut());
  assert.equal(asks(), false);
});

// ---- Failures ----

for (const [name, answer, reason] of [
  ['offline', offline, /could not be reached/],
  ['429', () => reply(429, { error: 'Too many requests.' }), /Too many requests/],
  ['500', () => reply(500, { error: 'Broken.' }), /Broken/],
  ['503', () => reply(503, { error: 'Unavailable.' }), /Unavailable/],
  ['200 with junk', () => new Response('<html>'), /not saved/],
]) {
  test(`${name}: the change is kept, said to be unsaved, and saved after a growing wait`, async () => {
    const app = await open();
    api.script = answer;
    app.change(add('a'));
    await wait(1000);
    assert.match(app.list.problem, reason);
    assert.match(app.list.problem, /not saved.*will try again/);
    assert.deepEqual(ids(app.list.value), ['a']);
    assert.equal(app.list.saving, true);

    const sent = () => api.requests.length;
    let before = sent();
    app.change(add('b'));
    await wait(4999);
    assert.equal(sent(), before, 'another change does not cut the wait short');
    await wait(1);
    assert.ok(sent() > before);
    before = sent();
    await wait(9999);
    assert.equal(sent(), before, 'the second wait is twice as long');

    api.script = null;
    await wait(1);
    assert.deepEqual(ids(api.doc(LIST)), ['a', 'b']);
    assert.equal(app.list.problem, null);
    assert.equal(app.list.saving, false);
  });
}

test('the wait between tries grows to a minute and no further', async () => {
  const app = await open();
  const tries = [];
  api.script = () => (tries.push(Date.now()), reply(500, { error: 'Broken.' }));
  app.change(add('a'));
  for (let second = 0; second < 260; second++) await wait(1000);
  const waits = tries.slice(1).map((time, i) => (time - tries[i]) / 1000);
  assert.deepEqual(waits, [5, 10, 20, 40, 60, 60, 60]);
});

// ---- A daily limit ----

const LIMIT = "You have reached today's limit for saving. It resets at midnight UTC.";
const HOUR = 3600;
const usedUp = (retryAfter) => () =>
  new Response(JSON.stringify({ error: LIMIT }), { status: 429, headers: { 'Retry-After': String(retryAfter) } });
/** Lets this many seconds pass, in steps as short as the app's shortest wait. */
const passSeconds = async (seconds) => {
  for (let left = seconds; left > 0; left -= 5) await wait(Math.min(5, left) * 1000);
};

test('a save refused until midnight is sent once, kept, and sent again only when the wait is over', async () => {
  const app = await open();
  api.script = usedUp(2 * HOUR);
  app.change(add('a'));
  await wait(1000);
  assert.equal(
    app.list.problem,
    `Your last changes to the shopping list are not saved. ${LIMIT} Keep this page open, and the app will try again later.`
  );
  app.change(add('b'));
  await passSeconds(2 * HOUR - 1);
  assert.equal(api.of('PUT').length, 1, 'nothing is sent while the limit lasts');
  assert.deepEqual(ids(app.list.value), ['a', 'b']);
  assert.equal(asks(), true, 'leaving asks, because the changes are only here');

  api.script = null;
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['a', 'b']);
  assert.equal(app.list.problem, null);
});

test('a list that cannot be loaded for the day is asked for once, and what was added waits', async () => {
  api.save(LIST, { items: [item('stored')] });
  const app = await open({ list: false });
  api.script = usedUp(HOUR);
  app.change(add('a'));
  await settle();
  await passSeconds(HOUR - 1);
  assert.equal(api.of('GET').length, 1);
  assert.deepEqual(ids(app.list.value), ['a']);
  api.script = null;
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['stored', 'a']);
});

for (const [what, retryAfter, seconds] of [
  ['a huge one waits a day and does not fire at once', '9'.repeat(400), 24 * HOUR],
  ['one of 30 seconds is waited for', 30, 30],
  ['a negative one is ignored', -7200, 5],
  ['garbage is ignored', 'soon', 5],
]) {
  test(`Retry-After on a refused save: ${what}`, async () => {
    const app = await open();
    api.script = usedUp(retryAfter);
    app.change(add('a'));
    await wait(1000);
    const before = api.of('PUT').length;
    await wait(seconds * 1000 - 1);
    assert.equal(api.of('PUT').length, before);
    await wait(1);
    assert.ok(api.of('PUT').length > before);
    assert.equal(/Keep this page open/.test(app.list.problem), seconds > 60);
  });
}

test('a document that is cut off is not shown in part, and the message is plain', async () => {
  api.save(LIST, { items: [item('a'), item('b')] });
  scriptFor('GET', [() => new Response(JSON.stringify(api.doc(LIST)).slice(0, -20), { headers: { ETag: '"v1"' } })]);
  const app = await open();
  assert.equal(app.list.status, 'failed');
  assert.deepEqual(ids(app.list.value), []);
  assert.equal(
    app.list.problem,
    'Could not load the shopping list. The answer from the recipe service was cut off or damaged. Please try again.'
  );
  // With a change to save the app tries again by itself, so the user is not asked to.
  scriptFor('GET', [() => new Response('{"items":[', { headers: { ETag: '"v1"' } })]);
  app.change(add('c'));
  await settle();
  assert.equal(
    app.list.problem,
    'Your last changes to the shopping list are not saved. The answer from the recipe service was cut off or damaged. The app will try again.'
  );
});

test('a save that worked while an older wait was running does not stop the later ones', async () => {
  const app = await open({ list: false });
  const { gate, open: finish } = held();
  api.script = () => gate.then(offline);
  app.change(add('a'));
  await wait(1000);
  finish();
  await settle();
  api.script = null;
  await wait(2000);
  app.change(add('b'));
  await settle();
  assert.deepEqual(ids(api.doc(LIST)), ['a', 'b']);
  app.change(add('c'));
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['a', 'b', 'c'], 'the old wait does not delay it');
  await wait(60_000);
  app.change(add('d'));
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['a', 'b', 'c', 'd']);
});

test('an app that was taken down tries its last save, but not for ever', async () => {
  const app = await open();
  api.script = offline;
  app.change(add('a'));
  app.unmount();
  await settle();
  const tried = api.of('PUT').length;
  assert.ok(tried > 0);
  await wait(300_000);
  assert.equal(api.of('PUT').length, tried);
});

test('a view opened again does not read the document while a change is unsaved', async () => {
  const app = await open();
  api.script = ({ method }) => (method === 'PUT' ? reply(400, { error: 'No.' }) : null);
  app.change(add('a'));
  await wait(1000);
  app.show({ list: false });
  await wait(6 * 60_000);
  app.show({ list: true });
  await settle();
  assert.equal(api.of('GET').length, 1);
  assert.deepEqual(ids(app.list.value), ['a']);
});

test('coming back online saves at once', async () => {
  const app = await open();
  api.script = offline;
  app.change(add('a'));
  await wait(1000);
  api.script = null;
  act(() => window.dispatchEvent(new window.Event('online')));
  await settle();
  assert.deepEqual(ids(api.doc(LIST)), ['a']);
  assert.equal(app.list.problem, null);
});

test('a 400 says what was refused and is not repeated until the next change', async () => {
  const app = await open();
  scriptFor('PUT', [() => reply(400, { error: 'An item is not allowed.' })]);
  app.change(add('a'));
  await wait(1000);
  assert.match(app.list.problem, /not saved\. An item is not allowed\.$/);
  assert.deepEqual(ids(app.list.value), ['a']);
  await wait(300_000);
  assert.equal(api.of('PUT').length, 1);
  app.change(add('b'));
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['a', 'b']);
  assert.equal(app.list.problem, null);
});

test('a list too large for the API says what to do, and is saved after that', async () => {
  const app = await open();
  scriptFor('PUT', [() => reply(413, { error: 'Request body is larger than 262144 bytes.' })]);
  app.change(add('a'));
  app.change(add('b'));
  await wait(1000);
  assert.equal(
    app.list.problem,
    'Your last changes to the shopping list are not saved. The shopping list has become too large to save. Remove some items, and the rest will be saved.'
  );
  await wait(300_000);
  assert.equal(api.of('PUT').length, 1, 'the same list is not sent again');
  app.change((list) => ({ items: list.items.filter((i) => i.id !== 'b') }));
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['a']);
  assert.equal(app.list.problem, null);
});

test('stored rows that lack a field do not stop later saves: every field is sent', async () => {
  api.save(LIST, { items: [{ id: 'old', item: 'flour' }, { id: 'old2', item: 'salt', amount: null, sources: 'Soup', checked: 1 }] });
  api.save(PLAN, { entries: [{ ...entry('e'), title: undefined }] });
  const app = await open({ plan: true });
  app.change(add('new'));
  act(() => app.plan.update(addEntry('new')));
  await wait(1000);
  assert.deepEqual(api.doc(LIST).items, [item('old', { item: 'flour' }), item('old2', { item: 'salt' }), item('new')]);
  assert.deepEqual(api.doc(PLAN).entries, [{ ...entry('e'), title: '' }, entry('new')]);
  assert.equal(app.list.problem, null);
  assert.equal(app.plan.problem, null);
});

// ---- Sessions ----

test('a 401 ends the session', async () => {
  api.script = () => reply(401, { error: 'Unauthorized' });
  const app = await open();
  assert.equal(app.expired(), 1);
  assert.deepEqual(app.list.value, { items: [] });
});

const NOT_RENEWED = /not saved\. Your sign-in could not be renewed\..*sign out and sign in again\.$/;

for (const [name, tryAgain] of [
  ['Reload', (app) => act(() => app.list.reload())],
  ['the next change', (app) => app.change(check('a'))],
]) {
  test(`a 401 does not throw an unsaved change away; ${name} tries again`, async () => {
    const app = await open();
    api.script = () => reply(401, { error: 'Unauthorized' });
    app.change(add('a'));
    await wait(1000);
    assert.equal(app.expired(), 0);
    assert.deepEqual(ids(app.list.value), ['a']);
    assert.match(app.list.problem, NOT_RENEWED);
    const tried = api.requests.length;
    await wait(300_000);
    assert.equal(api.requests.length, tried, 'not by itself: a pop-up needs a click');

    api.script = null;
    tryAgain(app);
    await wait(1000);
    assert.deepEqual(ids(api.doc(LIST)), ['a']);
    assert.equal(app.list.problem, null);
  });
}

test('a document by itself passes on a 401 with nothing unsaved in it; useKitchen looks at both', async () => {
  const app = await open();
  api.script = () => reply(401, { error: 'Unauthorized' });
  app.change(add('a'));
  await wait(1000);
  assert.equal(app.expired(), 0);
  app.show({ plan: true });
  await settle();
  assert.equal(app.expired(), 1);
  assert.deepEqual(app.list.value, { items: [] });
});

test('a 401 on the meal plan does not throw away an unsaved item, and Reload then stores it', async () => {
  const { told, kitchen, show } = await openKitchen();
  api.script = () => reply(401, { error: 'Unauthorized' });
  act(() => kitchen().shoppingList.update(addItem(item('m', { item: 'milk' }))));
  await wait(1000);
  assert.match(told.at(-1), NOT_RENEWED);

  show('meal-plan');
  await settle();
  assert.ok(!told.includes('EXPIRED'));
  assert.deepEqual(ids(kitchen().shoppingList.value), ['m']);
  assert.equal(kitchen().mealPlan.status, 'failed');
  assert.match(kitchen().mealPlan.problem, /^Could not load the meal plan\. Your sign-in could not be renewed\./);

  api.script = null;
  show('shopping-list');
  act(() => kitchen().shoppingList.reload());
  await settle();
  assert.deepEqual(ids(api.doc(LIST)), ['m']);
  assert.equal(kitchen().shoppingList.problem, null);

  // With nothing unsaved any more, a 401 ends the session again.
  api.script = () => reply(401, { error: 'Unauthorized' });
  act(() => kitchen().mealPlan.reload());
  await settle();
  assert.ok(told.includes('EXPIRED'));
});

test('a 401 on the shopping list does not throw away an unsaved change to the meal plan', async () => {
  const { told, kitchen, show } = await openKitchen('meal-plan');
  api.script = () => reply(401, { error: 'Unauthorized' });
  act(() => kitchen().mealPlan.update((plan) => addPlanned(plan, { ...entry('e'), title: 'Pie' }, '2026-12-22').plan));
  await wait(1000);
  show('shopping-list');
  await settle();
  assert.ok(!told.includes('EXPIRED'));
  assert.deepEqual(kitchen().mealPlan.value.entries.map(({ id }) => id), ['e']);
  assert.equal(kitchen().shoppingList.status, 'failed');
});

test('after a 401 with something unsaved, signing out warns once and then leaves', async () => {
  const { told, kitchen } = await openKitchen();
  api.script = () => reply(401, { error: 'Unauthorized' });
  act(() => kitchen().addRecipe({ ...nine.recipe, servings: 2 }, 2));
  await wait(1000);
  assert.match(told.at(-1), NOT_RENEWED);
  let left = 0;
  const leave = () => act(async () => void kitchen().signOutWhenSaved(async () => void left++));
  await leave();
  await settle();
  assert.match(told.at(-1), /^Your last change to the shopping list is not saved yet\. Sign out again/);
  assert.equal(left, 0);
  await leave();
  assert.equal(left, 1);
  assert.ok(!told.includes('EXPIRED'));
});

for (const [name, end] of [
  ["the app's session", (app) => app.endAppSession()],
  ["the API's session", () => setCurrentSession({ userId: 'bob', storage: 'cosmos' })],
]) {
  test(`nothing is sent once ${name} has ended, also when the other has not yet`, async () => {
    const app = await open();
    app.change(add('a'));
    end(app);
    await wait(60_000);
    assert.equal(api.of('PUT').length, 0);
  });
}

test('nothing of one user is shown to, or sent for, the next one', async () => {
  api.save(LIST, { items: [item('alices')] });
  const app = await open();
  app.change(add('alices-unsaved'));
  api.remove(LIST);
  api.save(LIST, { items: [item('bobs')] });
  act(() => app.signOut());
  await settle();
  act(() => app.signInAs('bob'));
  await wait(60_000);
  assert.deepEqual(ids(app.list.value), ['bobs']);
  assert.equal(api.of('PUT').length, 0);
  const notAlice = app.values.filter((v) => v.user !== 'alice');
  assert.ok(notAlice.length > 0);
  assert.ok(notAlice.every((v) => !v.ids.some((id) => id.startsWith('alices'))), 'not even for one render');
});

test('one user taking the place of another directly is handled the same', async () => {
  api.save(LIST, { items: [item('alices')] });
  const app = await open();
  app.change(add('alices-unsaved'));
  act(() => app.signInAs('bob'));
  await wait(60_000);
  assert.equal(api.of('PUT').length, 0);
  assert.ok(app.values.filter((v) => v.user === 'bob').every((v) => !v.ids.includes('alices-unsaved')));
});

test('late answers of an ended session are ignored', async () => {
  for (const method of ['GET', 'PUT']) {
    const { gate, open: finish } = held();
    scriptFor(method, [() => gate.then(() => reply(200, { items: [item('late')] }, '"late"'))]);
    const app = await open();
    app.change(add('a'));
    await wait(1000);
    act(() => app.signOut());
    act(() => app.signInAs('bob'));
    await settle();
    finish();
    await settle();
    assert.deepEqual(app.list.value, { items: [] }, method);
    assert.equal(app.list.saving, false);
    cleanup();
    api.remove(LIST);
  }
});

// ---- Browser-only mode ----

const stored = (name, user = 'alice') => JSON.parse(localStorage.getItem(`recipe-vault.${name}.v1.${user}`));

test('browser-only: saved per user in localStorage, with no request, and other tabs are respected', async () => {
  const app = await open({ storage: 'browser-local' });
  app.change(add('mine'));
  await wait(1000);
  assert.deepEqual(ids(stored('shopping-list')), ['mine']);
  localStorage.setItem('recipe-vault.shopping-list.v1.alice', JSON.stringify({ items: [item('other-tab')] }));
  app.change(add('more'));
  await wait(1000);
  assert.deepEqual(ids(stored('shopping-list')), ['other-tab', 'more']);
  assert.deepEqual(ids(app.list.value), ['other-tab', 'more']);
  act(() => app.signOut());
  act(() => app.signInAs('bob'));
  await settle();
  assert.deepEqual(app.list.value, { items: [] });
  assert.equal(api.requests.length, 0);
});

test('browser-only: a full storage is a problem that keeps the change', async () => {
  const app = await open({ storage: 'browser-local' });
  const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const setItem = () => {
    throw new DOMException('Full.', 'QuotaExceededError');
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem } });
  app.change(add('a'));
  await wait(1000);
  Object.defineProperty(globalThis, 'localStorage', real);
  assert.match(app.list.problem, /not saved\. Full\./);
  await wait(5000);
  assert.deepEqual(ids(stored('shopping-list')), ['a']);
});

// ---- Deleting data ----

for (const storage of ['cosmos', 'browser-local']) {
  test(`${storage}: clear empties one document for good and leaves the other with its unsaved change`, async () => {
    const app = await open({ storage, plan: true });
    app.change(add('a'));
    act(() => app.plan.update(addEntry('e1')));
    await wait(1000);
    app.change(add('unsaved'));
    act(() => app.plan.update(addEntry('unsaved')));
    api.remove(PLAN);
    act(() => app.plan.clear());
    assert.deepEqual(app.plan.value, { entries: [] });
    assert.equal(app.plan.status, 'ready');
    assert.equal(app.plan.saving, false);
    if (storage === 'browser-local') assert.equal(stored('meal-plan'), null);
    await wait(60_000);
    const doc = (path, name) => (storage === 'cosmos' ? api.doc(path) : stored(name));
    assert.equal(doc(PLAN, 'meal-plan'), null, 'no pending save brought it back');
    assert.deepEqual(ids(doc(LIST, 'shopping-list')), ['a', 'unsaved']);

    act(() => app.plan.update(addEntry('e2')));
    await wait(1000);
    assert.deepEqual(ids(doc(PLAN, 'meal-plan')), ['e2'], 'a new change is saved as usual');
  });
}

test('clear drops a save under way: its late answer changes nothing', async () => {
  const app = await open();
  const { gate, open: finish } = held();
  scriptFor('PUT', [() => gate.then(() => reply(200, { items: [item('late')] }, '"late"'))]);
  app.change(add('a'));
  await wait(1000);
  act(() => app.list.clear());
  finish();
  await wait(60_000);
  assert.deepEqual(app.list.value, { items: [] });
  assert.equal(api.of('PUT').length, 1);
});

test('deleteWithDocuments waits for a save under way and sends nothing until the delete is done', async () => {
  const app = await open({ plan: true });
  const { gate, open: finish } = held();
  scriptFor('PUT', [(request) => gate.then(() => api.handle(request))]);
  app.change(add('a'));
  await wait(1000);
  app.change(add('b'));
  act(() => app.plan.update(addEntry('kept')));

  const deleting = held();
  let deleted = false;
  const done = deleteWithDocuments([app.list], async () => {
    api.remove(LIST);
    deleted = true;
    await deleting.gate;
    return 'done';
  });
  await settle();
  assert.equal(deleted, false, 'the save under way could still land after the delete');
  finish();
  await settle();
  assert.equal(deleted, true);
  await wait(60_000);
  setHidden(true);
  await settle();
  assert.equal(api.of('PUT').length, 1);
  assert.deepEqual(ids(api.doc(PLAN)), ['kept'], 'the document that was not chosen goes on saving');
  deleting.open();
  await act(async () => assert.equal(await done, 'done'));
  await wait(60_000);
  assert.equal(api.doc(LIST), null);
  assert.deepEqual(app.list.value, { items: [] });
});

test('after a failed delete the document is read again and its unsaved change is saved', async () => {
  api.save(LIST, { items: [item('a')] });
  const app = await open();
  app.change(add('b'));
  const failure = new Error('Too busy.');
  await act(async () => assert.rejects(deleteWithDocuments([app.list], () => Promise.reject(failure)), failure));
  await settle();
  assert.deepEqual(ids(api.doc(LIST)), ['a', 'b']);
});

test('a delete that failed part-way shows what is left, also with nothing unsaved', async () => {
  api.save(LIST, { items: [item('a')] });
  const app = await open();
  const partWay = async () => {
    api.remove(LIST);
    throw new Error('Too busy.');
  };
  await act(async () => assert.rejects(deleteWithDocuments([app.list], partWay), /Too busy/));
  await settle();
  assert.deepEqual(app.list.value, { items: [] });
});

test('a delete that is answered after the end of its session empties nothing of the next user', async () => {
  const app = await open();
  const cleared = [];
  // As useKitchen's list, whose clear also drops what the app still has to tell its user.
  const list = { ...app.list, clear: () => cleared.push('list') };
  const { gate, open: finish } = held();
  let result;
  const done = deleteWithDocuments([list], () => gate.then(() => 'deleted')).then((value) => (result = value));
  await settle();
  act(() => app.signOut());
  act(() => app.signInAs('bob'));
  await settle();
  app.change(add('bobs'));
  finish();
  await act(async () => done);
  assert.equal(result, 'deleted', 'the delete itself was done');
  assert.deepEqual(cleared, []);
  await wait(1000);
  assert.deepEqual(ids(api.doc(LIST)), ['bobs']);
});

test('a delete that waited past the end of its session is not run for the next user', async () => {
  const app = await open();
  const { gate, open: finish } = held();
  scriptFor('PUT', [() => gate.then(offline)]);
  app.change(add('a'));
  await wait(1000);
  let ran = false;
  const refused = assert.rejects(
    deleteWithDocuments([app.list], async () => {
      ran = true;
    }),
    { name: 'SessionChangedError' }
  );
  act(() => app.signOut());
  act(() => app.signInAs('bob'));
  finish();
  await settle();
  await refused;
  assert.equal(ran, false);
});

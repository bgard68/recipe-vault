// The meal plan screen and the dialog that plans a recipe, with a fake UserDocument.
import './support/dom.mjs';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement as h, useState } from 'react';

// Vite turns a stylesheet import into a style element; Node cannot load one, so it is empty here.
registerHooks({
  load: (url, context, nextLoad) =>
    url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context),
});
const { MealPlanView } = await import('../src/components/MealPlanView.tsx');
const { PlanRecipeDialog } = await import('../src/components/PlanRecipeDialog.tsx');

const noop = () => undefined;
const soup = { id: 'soup', title: 'Soup', description: '', category: 'Dinner', difficulty: 'Easy', prepTime: 1, cookTime: 1, servings: 4, rating: 0, favorite: false, tags: ['warm'], ingredients: [], steps: [], notes: '', createdAt: '', updatedAt: '' };
const cake = { ...soup, id: 'cake', title: 'Cake', servings: 8, tags: [] };
const entry = (id, date, recipe = soup, servings = 4) => ({ id, date, recipeId: recipe.id, title: recipe.title, servings });

let current; // The plan as the fake document holds it.
let setCurrent; // Changes it as another tab would.
let changes; // Every function given to update.
let realGetClientRects;

beforeEach(() => {
  // A Wednesday, at noon where the test runs.
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 2, 4, 12) });
  Object.defineProperty(navigator, 'language', { value: 'en-GB', configurable: true });
  // happy-dom lays nothing out, so useDialogFocus would find no visible control.
  realGetClientRects = HTMLElement.prototype.getClientRects;
  HTMLElement.prototype.getClientRects = () => [{}];
  changes = [];
});
afterEach(() => {
  cleanup();
  mock.timers.reset();
  mock.restoreAll();
  HTMLElement.prototype.getClientRects = realGetClientRects;
});

function useFakePlan(entries, overrides) {
  const [value, setValue] = useState({ entries });
  current = value;
  setCurrent = setValue;
  const update = (change) => {
    changes.push(change);
    setValue(change);
  };
  return { value, status: 'ready', saving: false, problem: null, reload: noop, update, ...overrides };
}

function show({ entries = [], plan = {}, ...props } = {}) {
  const Host = () =>
    h(MealPlanView, {
      plan: useFakePlan(entries, plan),
      recipes: [soup, cake],
      recipesReady: true,
      onOpenRecipe: noop,
      onAddToShoppingList: noop,
      ...props,
    });
  return render(h(Host));
}

/** Whether a long date has a comma after the weekday depends on Node's locale data, not on us. */
const noCommas = (text) => text.replaceAll(',', '');
const button = (name) =>
  screen.getByRole('button', { name: typeof name === 'string' ? (found) => noCommas(found) === noCommas(name) : name });
const day = (name) => screen.getByRole('listitem', { name });
const dayNames = () => screen.getAllByRole('heading', { level: 3 }).map((x) => x.textContent);
/** Enter or Space on a button: it must take focus, then the browser sends it a click. */
const press = (element) => {
  element.focus();
  assert.ok(document.activeElement === element, 'can be focused');
  fireEvent.click(element, { detail: 0 });
};
/** A mouse click, which leaves focus where it was in some browsers. */
const clickOn = (element) => fireEvent.click(element, { detail: 1 });
const statusText = () => noCommas(screen.getAllByRole('status').map((x) => x.textContent).join(' '));
const change = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const withoutIds = () => current.entries.map((e) => ({ ...e, id: '' }));

test('shows this week by the locale, marks today in words, and goes back and forward', () => {
  show({ entries: [entry('a', '2026-03-04'), entry('b', '2026-03-12', cake)] });
  assert.deepEqual(dayNames(), ['Monday2 Mar', 'Tuesday3 Mar', 'Wednesday4 MarToday', 'Thursday5 Mar', 'Friday6 Mar', 'Saturday7 Mar', 'Sunday8 Mar']);
  assert.ok(within(day(/^Wednesday/)).getByRole('button', { name: 'Soup' }));

  for (const use of [press, clickOn]) {
    use(button('Next week'));
    assert.equal(dayNames()[0], 'Monday9 Mar');
    assert.ok(button('Cake'));
    use(button('Previous week'));
    use(button('Previous week'));
    assert.equal(dayNames()[0], 'Monday23 Feb');
    use(button('This week'));
    assert.equal(dayNames()[2], 'Wednesday4 MarToday');
  }
});

test('the week starts on Sunday for a user in the United States', () => {
  Object.defineProperty(navigator, 'language', { value: 'en-US', configurable: true });
  show();
  assert.equal(dayNames()[0], 'SundayMar 1');
});

test('today moves on at midnight with the page left open, and so does the week', () => {
  const timers = [];
  mock.method(window, 'setTimeout', (run, ms) => timers.push({ run, ms }));
  mock.method(window, 'clearTimeout', noop);
  mock.timers.setTime(new Date(2026, 2, 8, 23, 59).getTime());
  show();
  assert.equal(dayNames()[6], 'Sunday8 MarToday');
  assert.equal(timers.at(-1).ms, 60_000);
  mock.timers.setTime(new Date(2026, 2, 9).getTime());
  act(() => timers.at(-1).run());
  assert.equal(dayNames()[0], 'Monday9 MarToday');
  mock.timers.setTime(new Date(2026, 2, 10).getTime());
  act(() => timers.at(-1).run());
  assert.equal(dayNames()[1], 'Tuesday10 MarToday');
});

test('today is right after the computer slept', () => {
  show();
  mock.timers.setTime(new Date(2026, 2, 5, 8).getTime());
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(dayNames()[3], 'Thursday5 MarToday');
});

test('a recipe is found by searching and added with its own servings; focus goes back to Add', () => {
  for (const use of [press, clickOn]) {
    changes = [];
    show();
    const add = button('Add a recipe to Friday 6 March 2026');
    add.focus();
    use(add);
    const dialog = screen.getByRole('dialog', { name: 'Add a recipe' });
    const search = within(dialog).getByLabelText('Search your recipes');
    assert.ok(document.activeElement === search, 'the search has focus');
    fireEvent.change(search, { target: { value: 'nothing like it' } });
    assert.equal(within(dialog).getByRole('status').textContent, 'No recipes match your search.');
    fireEvent.change(search, { target: { value: 'cak' } });
    assert.ok(within(dialog).queryByRole('button', { name: /Soup/ }) === null, 'Soup is not offered');
    use(within(dialog).getByRole('button', { name: /Cake/ }));

    assert.ok(screen.queryByRole('dialog') === null, 'the dialog is closed');
    assert.ok(document.activeElement === add, 'the Add button has focus');
    assert.deepEqual(withoutIds(), [{ id: '', date: '2026-03-06', recipeId: 'cake', title: 'Cake', servings: 8 }]);
    assert.match(statusText(), /"Cake" is planned for Friday 6 March 2026\./);
    assert.equal(changes[0](current), current, 'applied again after a conflict, it adds nothing');
    cleanup();
  }
});

test('a recipe saved without servings is offered without "Serves 0"', () => {
  const bread = { ...soup, id: 'bread', title: 'Bread', servings: 0 };
  show({ recipes: [soup, bread] });
  press(button('Add a recipe to Friday 6 March 2026'));
  const dialog = screen.getByRole('dialog', { name: 'Add a recipe' });
  const choices = [...dialog.querySelectorAll('.meal-plan-choice')].map((choice) => [...choice.children].map((part) => part.textContent));
  // Bread has its title alone: nothing is said of servings it does not have.
  assert.deepEqual(choices, [['Bread'], ['Soup', 'Serves 4']]);
  assert.doesNotMatch(dialog.textContent, /Serves 0/);
  assert.ok(within(dialog).getByRole('button', { name: 'Bread' }), 'named by its title alone');
});

test('the day and servings are changed, and focus follows the recipe', () => {
  show({ entries: [entry('a', '2026-03-04')] });
  press(button('Change day or servings of Soup, Wednesday 4 March 2026'));
  assert.ok(document.activeElement === screen.getByLabelText('Day'), 'the day has focus');
  change('Day', '2026-03-06');
  change('Servings', '6');
  // Enter in a field submits the form.
  fireEvent.submit(document.querySelector('form'));

  assert.deepEqual(current.entries, [entry('a', '2026-03-06', soup, 6)]);
  assert.ok(within(day(/^Friday/)).getByText('6 servings'));
  const moved = button('Change day or servings of Soup, Friday 6 March 2026');
  assert.ok(document.activeElement === moved, 'focus followed the recipe');
  assert.match(statusText(), /"Soup" is planned for Friday 6 March 2026 6 servings\./);
  assert.equal(changes[0](current), current);
});

test('moved to another week, focus stays on the day it left', () => {
  show({ entries: [entry('a', '2026-03-04')] });
  clickOn(button(/^Change day/));
  change('Day', '2026-04-01');
  clickOn(button('Save'));
  assert.equal(current.entries[0].date, '2026-04-01');
  assert.ok(document.activeElement === button('Add a recipe to Wednesday 4 March 2026'), 'the day it left has focus');
});

test('a recipe removed elsewhere while it is being changed is not said to be changed', () => {
  show({ entries: [entry('a', '2026-03-04')] });
  press(button(/^Change day/));
  act(() => setCurrent({ entries: [] }));
  press(button('Save'));
  assert.match(statusText(), /"Soup" was removed in another tab or on another device/);
  assert.deepEqual(changes, []);
});

test('a wrong day or servings is announced on its field and nothing is saved', () => {
  show({ entries: [entry('a', '2026-03-04')] });
  press(button(/^Change day/));
  for (const wrong of ['1.5', '0', '101', '']) {
    change('Servings', wrong);
    press(button('Save'));
    const servings = screen.getByLabelText('Servings');
    assert.equal(screen.getByRole('alert').textContent, 'Servings must be a whole number from 1 to 100.');
    assert.equal(servings.getAttribute('aria-invalid'), 'true');
    assert.equal(servings.getAttribute('aria-describedby'), screen.getByRole('alert').id);
    assert.ok(document.activeElement === servings, 'the servings have focus');
  }
  change('Servings', '2');
  change('Day', '');
  press(button('Save'));
  assert.equal(screen.getByRole('alert').textContent, 'Choose a day.');
  assert.deepEqual(changes, []);
});

test('a recipe is removed, and focus goes to that day', () => {
  for (const use of [press, clickOn]) {
    changes = [];
    show({ entries: [entry('a', '2026-03-04'), entry('b', '2026-03-04', cake)] });
    use(button('Remove Soup from Wednesday 4 March 2026'));
    assert.deepEqual(current.entries.map((e) => e.id), ['b']);
    assert.ok(document.activeElement === button('Add a recipe to Wednesday 4 March 2026'), 'the day it left has focus');
    assert.match(statusText(), /"Soup" was removed from Wednesday 4 March 2026\./);
    assert.equal(changes[0](current), current);
    cleanup();
  }
});

test('a planned recipe opens', () => {
  const opened = [];
  show({ entries: [entry('a', '2026-03-04')], onOpenRecipe: (r) => opened.push(r) });
  press(button('Soup'));
  clickOn(button('Soup'));
  assert.deepEqual(opened, [soup, soup]);
});

test('the week goes to the shopping list once confirmed, and says so before a second time', () => {
  const sent = [];
  const gone = { ...entry('c', '2026-03-05'), recipeId: 'gone', title: 'Old stew' };
  show({
    entries: [entry('a', '2026-03-04', soup, 6), entry('b', '2026-03-08', cake, 8), gone, entry('d', '2026-03-09')],
    onAddToShoppingList: (additions) => sent.push(additions),
  });
  const open = button('Add this week to the shopping list');
  press(open);
  const dialog = screen.getByRole('dialog', { name: 'Add this week to the shopping list' });
  assert.match(dialog.textContent, /Soup, 6 servings/);
  assert.match(dialog.textContent, /Left out, because the recipe was deleted:Old stew/);
  assert.deepEqual(sent, [], 'nothing is added before the answer');
  press(within(dialog).getByRole('button', { name: 'Add' }));
  assert.deepEqual(
    sent.map((additions) => additions.map(({ recipe, factor }) => [recipe.id, factor])),
    [[['soup', 1.5], ['cake', 1]]]
  );
  assert.equal(statusText(), '', 'the shopping list itself says what was added');
  assert.ok(document.activeElement === open, 'the button that opened the dialog has focus');

  press(open);
  assert.match(screen.getByRole('dialog').textContent, /You already chose to add this week\./);
  press(button('Cancel'));
  assert.equal(sent.length, 1);
  clickOn(open);
  clickOn(button('Add again'));
  assert.equal(sent.length, 2);

  press(button('Next week'));
  press(button('Add this week to the shopping list'));
  assert.doesNotMatch(screen.getByRole('dialog').textContent, /already chose/);
});

test('a deleted recipe keeps its title, says so, and can only be changed or removed', () => {
  show({ entries: [entry('a', '2026-03-04', { ...soup, id: 'gone', title: '<img src=x onerror=alert(1)>' })] });
  const wednesday = day(/^Wednesday/);
  assert.match(wednesday.textContent, /<img src=x onerror=alert\(1\)>4 servingsThis recipe was deleted\./);
  assert.ok(document.querySelector('img') === null, 'the title is text, not markup');
  assert.ok(screen.queryByRole('button', { name: '<img src=x onerror=alert(1)>' }) === null, 'it cannot be opened');
  assert.equal(button('Add this week to the shopping list').disabled, true);
  assert.ok(button(/^Remove <img/));
});

test('while the recipes are not loaded, a planned one is not called deleted', () => {
  show({ entries: [entry('a', '2026-03-04')], recipes: [], recipesReady: false });
  assert.doesNotMatch(day(/^Wednesday/).textContent, /deleted/);
});

test('Escape and a click outside close a dialog; Escape does not reach the page underneath', () => {
  let reached = 0;
  const underneath = (e) => {
    if (e.key === 'Escape') reached++;
  };
  show();
  const add = button('Add a recipe to Friday 6 March 2026');
  press(add);
  window.addEventListener('keydown', underneath);
  try {
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  } finally {
    window.removeEventListener('keydown', underneath);
  }
  assert.ok(screen.queryByRole('dialog') === null, 'the dialog is closed');
  assert.ok(document.activeElement === add, 'the Add button has focus');
  assert.equal(reached, 0);

  press(add);
  clickOn(screen.getByLabelText('Search your recipes'));
  clickOn(screen.getByRole('dialog'));
  assert.ok(screen.queryByRole('dialog') === null, 'the dialog is closed');
});

test('Tab stays inside the dialog', () => {
  show();
  press(button('Add a recipe to Friday 6 March 2026'));
  const inside = within(screen.getByRole('dialog')).getAllByRole('button');
  inside.at(-1).focus();
  fireEvent.keyDown(document.activeElement, { key: 'Tab' });
  assert.ok(document.activeElement === inside[0], 'Tab went back to the first control');
});

test('empty, loading, failed, saving and problem states', () => {
  let reloads = 0;
  const reload = () => reloads++;
  show();
  assert.ok(screen.getByText(/Nothing is planned for this week/));
  cleanup();

  show({ plan: { status: 'loading' } });
  assert.equal(screen.getByRole('status').textContent, 'Loading your meal plan...');
  cleanup();

  show({ plan: { status: 'failed', problem: 'No connection.', reload } });
  assert.match(screen.getByRole('alert').textContent, /No connection\./);
  press(button('Try again'));
  assert.equal(reloads, 1);
  cleanup();

  show({ entries: [entry('a', '2026-03-04')], plan: { saving: true, reload } });
  assert.ok(screen.getByText('Saving...'));
  assert.ok(screen.queryByRole('alert') === null, 'no problem is shown');
  cleanup();

  show({ entries: [entry('a', '2026-03-04')], plan: { saving: true, problem: 'Not saved.', reload } });
  assert.ok(screen.queryByText('Saving...') === null, 'it may not be tried again');
  assert.match(screen.getByRole('alert').textContent, /Not saved\./);
  assert.ok(button('Soup'), 'the plan stays on the screen');
  press(button('Reload the plan'));
  assert.equal(reloads, 2);
});

test('a full plan says so and stays as it is', () => {
  show({ entries: Array.from({ length: 200 }, (_, i) => entry(`e${i}`, '2026-04-01')) });
  press(button('Add a recipe to Friday 6 March 2026'));
  press(button(/^Soup/));
  assert.match(statusText(), /The meal plan is full \(200 recipes\)/);
  assert.deepEqual(changes, []);
});

test('with no recipes, the dialog says to add one first', () => {
  show({ recipes: [] });
  press(button('Add a recipe to Friday 6 March 2026'));
  assert.match(screen.getByRole('dialog').textContent, /You have no recipes yet/);
});

function showPlanDialog({ entries = [], plan = {}, servings = 6 } = {}) {
  const calls = { notified: [], closed: 0 };
  const Host = () =>
    h(PlanRecipeDialog, {
      recipe: soup,
      servings,
      plan: useFakePlan(entries, plan),
      onClose: () => calls.closed++,
      notify: (message) => calls.notified.push(message),
    });
  render(h(Host));
  return calls;
}

test('from a recipe: starts at today and the servings shown, adds, tells and closes', () => {
  const calls = showPlanDialog();
  assert.ok(screen.getByRole('dialog', { name: 'Add to meal plan' }));
  assert.equal(screen.getByLabelText('Day').value, '2026-03-04');
  assert.equal(screen.getByLabelText('Servings').value, '6');
  change('Day', '2026-03-10');
  press(button('Add to meal plan'));
  assert.deepEqual(withoutIds(), [{ id: '', date: '2026-03-10', recipeId: 'soup', title: 'Soup', servings: 6 }]);
  assert.deepEqual(calls.notified.map(noCommas), ['Planned for Tuesday 10 March for 6 servings.']);
  assert.equal(calls.closed, 1);
  assert.equal(changes[0](current), current);
});

test('from a recipe: servings above 100 are brought down to 100', () => {
  showPlanDialog({ servings: 250 });
  assert.equal(screen.getByLabelText('Servings').value, '100');
  press(button('Add to meal plan'));
  assert.equal(current.entries[0].servings, 100);
});

test('from a recipe: a full plan makes room from old entries and says so, else explains', () => {
  const many = (count, date) => Array.from({ length: count }, (_, i) => entry(`${date}${i}`, date));
  let calls = showPlanDialog({ entries: [...many(1, '2025-06-01'), ...many(199, '2026-04-01')] });
  press(button('Add to meal plan'));
  assert.equal(current.entries.length, 200);
  assert.match(calls.notified[0], /1 recipe planned more than 8 weeks ago was removed\.$/);
  cleanup();

  calls = showPlanDialog({ entries: many(200, '2026-04-01') });
  press(button('Add to meal plan'));
  assert.match(screen.getByRole('alert').textContent, /The meal plan is full/);
  assert.deepEqual(calls, { notified: [], closed: 0 });
});

test('from a recipe: nothing can be added before the plan is loaded', () => {
  let reloads = 0;
  showPlanDialog({ plan: { status: 'loading' } });
  assert.equal(button('Add to meal plan').disabled, true);
  fireEvent.submit(document.querySelector('form'));
  assert.deepEqual(changes, []);
  cleanup();
  showPlanDialog({ plan: { status: 'failed', problem: 'No connection.', reload: () => reloads++ } });
  assert.match(screen.getByRole('alert').textContent, /No connection\./);
  press(button('Try again'));
  assert.equal(reloads, 1);
});

/** Like show, for props that change while the view is open. The returned function changes them. */
function showLive(entries, first) {
  const Host = (props) =>
    h(MealPlanView, {
      plan: useFakePlan(entries),
      recipes: [soup, cake],
      recipesReady: true,
      onOpenRecipe: noop,
      onAddToShoppingList: noop,
      ...props,
    });
  const { rerender } = render(h(Host, first));
  return (props) => rerender(h(Host, props));
}

/** The name of the button that has focus, or BODY when nothing has. */
const focused = () => {
  const { activeElement } = document;
  if (activeElement === document.body) return 'BODY';
  return noCommas(activeElement.getAttribute('aria-label') ?? activeElement.textContent.trim());
};
const dialogText = () => screen.getByRole('dialog').textContent;
const elsewhere = (...entries) => act(() => setCurrent({ entries }));
const many = (count, date) => Array.from({ length: count }, (_, i) => entry(`${date}-${i}`, date));

test('changing the day keeps the servings that another device changed meanwhile', () => {
  show({ entries: [entry('a', '2026-03-04')] });
  press(button(/^Change day/));
  elsewhere(entry('a', '2026-03-04', soup, 8));
  change('Day', '2026-03-06');
  press(button('Save'));
  assert.deepEqual(current.entries, [entry('a', '2026-03-06', soup, 8)]);
  assert.match(statusText(), /"Soup" is planned for Friday 6 March 2026 8 servings\./);
  // Applied again after a conflict, to a version saved elsewhere even later.
  const newer = { entries: [entry('a', '2026-03-05', soup, 9)] };
  assert.deepEqual(changes[0](newer).entries, [entry('a', '2026-03-06', soup, 9)]);
});

test('changing the servings keeps the day that another device changed meanwhile', () => {
  show({ entries: [entry('a', '2026-03-04')] });
  press(button(/^Change day/));
  elsewhere(entry('a', '2026-03-05'));
  change('Servings', '6');
  press(button('Save'));
  assert.deepEqual(current.entries, [entry('a', '2026-03-05', soup, 6)]);
  assert.match(statusText(), /"Soup" is planned for Thursday 5 March 2026 6 servings\./);
  assert.equal(focused(), 'Change day or servings of Soup Thursday 5 March 2026');
  const newer = { entries: [entry('a', '2026-03-07', soup, 9)] };
  assert.deepEqual(changes[0](newer).entries, [entry('a', '2026-03-07', soup, 6)]);
});

test('the plan does not say that the week was added, which only the shopping list knows', () => {
  const sent = [];
  show({ entries: [entry('a', '2026-03-04')], onAddToShoppingList: (additions) => sent.push(additions) });
  const open = button('Add this week to the shopping list');
  press(open);
  assert.doesNotMatch(dialogText(), /You already/);
  press(button('Add'));
  assert.equal(sent.length, 1);
  assert.equal(statusText(), '');

  // The warning stays true when the list refused everything, and with another recipe in the week.
  press(button('Add a recipe to Friday 6 March 2026'));
  press(button(/^Cake/));
  press(open);
  assert.match(dialogText(), /You already chose to add this week\. Any of these ingredients that were added before are added again\./);
  assert.doesNotMatch(dialogText(), /You have already added/);
});

test('while the recipes are not loaded the picker says so, and offers them once they are', () => {
  const setProps = showLive([], { recipes: [], recipesReady: false });
  press(button('Add a recipe to Friday 6 March 2026'));
  assert.match(dialogText(), /Your recipes are not loaded yet\./);
  assert.doesNotMatch(dialogText(), /You have no recipes/);
  setProps({ recipesReady: false });
  assert.match(dialogText(), /Your recipes are not loaded yet\./);
  assert.equal(screen.queryAllByRole('button', { name: /^Cake/ }).length, 0, 'not from the list before a reload');

  const said = within(screen.getByRole('dialog')).getByRole('status');
  setProps({ recipesReady: true });
  assert.equal(said.textContent, '2 recipes', 'told where it said that they were not loaded');
  press(button(/^Cake/));
  assert.deepEqual(current.entries.map((e) => e.title), ['Cake']);
});

test('the shopping dialog calls nothing deleted and adds nothing while the recipes are not loaded', () => {
  const sent = [];
  const onAddToShoppingList = (additions) => sent.push(additions);
  const setProps = showLive([entry('a', '2026-03-04')], { onAddToShoppingList });
  press(button('Add this week to the shopping list'));
  for (const recipes of [[], [soup]]) {
    setProps({ onAddToShoppingList, recipes, recipesReady: false });
    assert.doesNotMatch(dialogText(), /deleted/);
    assert.match(within(screen.getByRole('dialog')).getByRole('status').textContent, /Your recipes are not loaded yet\./);
    assert.equal(button('Add').disabled, true);
  }
  fireEvent.click(button('Add'));
  assert.deepEqual(sent, []);
  // The button that opened it is disabled by now, so it cannot take focus.
  press(button('Cancel'));
  assert.equal(focused(), 'This week');
});

const WAYS_TO_CLOSE = {
  Cancel: () => press(button('Cancel')),
  Close: () => press(button('Close')),
  Escape: () => fireEvent.keyDown(document.activeElement, { key: 'Escape' }),
  backdrop: () => clickOn(screen.getByRole('dialog')),
};

for (const [name, close] of Object.entries(WAYS_TO_CLOSE)) {
  test(`${name} closes the change dialog with focus on the recipe, or its day when it is gone`, () => {
    const opened = () => {
      show({ entries: [entry('a', '2026-03-04')] });
      press(button(/^Change day/));
    };
    opened();
    close();
    assert.equal(focused(), 'Change day or servings of Soup Wednesday 4 March 2026');
    assert.deepEqual(changes, []);
    cleanup();

    opened();
    elsewhere(entry('a', '2026-03-06'));
    close();
    assert.equal(focused(), 'Change day or servings of Soup Friday 6 March 2026', 'moved elsewhere');
    cleanup();

    opened();
    elsewhere();
    close();
    assert.equal(screen.queryAllByRole('dialog').length, 0);
    assert.equal(focused(), 'Add a recipe to Wednesday 4 March 2026', 'removed elsewhere');
  });
}

test('saving a recipe that was removed elsewhere moves focus to its day', () => {
  show({ entries: [entry('a', '2026-03-04')] });
  press(button(/^Change day/));
  elsewhere();
  change('Day', '2026-03-06');
  press(button('Save'));
  assert.equal(focused(), 'Add a recipe to Wednesday 4 March 2026');
});

test('a dialog for a day that left the screen at midnight closes with focus on "This week"', () => {
  mock.timers.setTime(new Date(2026, 2, 8, 23, 59).getTime());
  show();
  press(button('Add a recipe to Sunday 8 March 2026'));
  mock.timers.setTime(new Date(2026, 2, 9).getTime());
  act(() => void window.dispatchEvent(new Event('focus')));
  press(button(/^Soup/));
  assert.deepEqual(current.entries.map((e) => e.date), ['2026-03-08'], 'planned for the day the dialog names');
  assert.equal(focused(), 'This week');
});

test('the week cannot go to the shopping list while the recipes are not loaded', () => {
  show({ entries: [entry('a', '2026-03-04')], recipesReady: false });
  assert.equal(button('Add this week to the shopping list').disabled, true);
});

test('a recipe planned over a year ago can still have its servings changed', () => {
  show({ entries: [entry('a', '2025-02-26')] });
  const previous = button('Previous week');
  for (let i = 0; i < 53; i++) clickOn(previous);
  press(button(/^Change day/));
  change('Servings', '2');
  press(button('Save'));
  assert.equal(screen.queryAllByRole('dialog').length, 0);
  assert.deepEqual(current.entries, [entry('a', '2025-02-26', soup, 2)]);
});

test('a renamed recipe has its new title in the day, the dialogs and the messages', () => {
  show({ entries: [{ ...entry('a', '2026-03-04'), title: 'Old name' }] });
  const onlyTheNewName = () => {
    assert.match(document.body.textContent, /Soup/);
    assert.doesNotMatch(document.body.textContent, /Old name/);
  };
  assert.match(day(/^Wednesday/).textContent, /Soup/);
  onlyTheNewName();
  press(button('Change day or servings of Soup, Wednesday 4 March 2026'));
  assert.match(dialogText(), /Soup/);
  onlyTheNewName();
  change('Servings', '5');
  press(button('Save'));
  assert.match(statusText(), /"Soup" is planned for/);
  press(button('Add this week to the shopping list'));
  assert.match(dialogText(), /Soup, 5 servings/);
  onlyTheNewName();
  press(button('Cancel'));
  press(button('Remove Soup from Wednesday 4 March 2026'));
  assert.match(statusText(), /"Soup" was removed from/);
});

test('a full plan makes room from old entries, and says so', () => {
  show({ entries: [entry('old', '2025-06-01'), ...many(199, '2026-04-01')] });
  press(button('Add a recipe to Friday 6 March 2026'));
  press(button(/^Soup/));
  assert.equal(current.entries.length, 200);
  assert.equal(current.entries.some((e) => e.id === 'old'), false);
  assert.match(
    statusText(),
    /"Soup" is planned for Friday 6 March 2026\. The plan was full so 1 recipe planned more than 8 weeks ago was removed\./
  );
});

test('a full plan closes the picker, so that its message can be seen', () => {
  show({ entries: many(200, '2026-04-01') });
  press(button('Add a recipe to Friday 6 March 2026'));
  press(button(/^Soup/));
  assert.match(statusText(), /The meal plan is full/);
  assert.equal(screen.queryAllByRole('dialog').length, 0);
  assert.equal(focused(), 'Add a recipe to Friday 6 March 2026');
});

test('a recipe the plan refused, at once or after a conflict, is not said to be planned', () => {
  const planSoup = () => {
    press(button('Add a recipe to Friday 6 March 2026'));
    press(button(/^Soup/));
  };
  show({ plan: { update: noop } });
  planSoup();
  assert.equal(statusText(), '', 'at once');
  cleanup();
  show();
  planSoup();
  assert.match(statusText(), /"Soup" is planned for/);
  elsewhere(...many(200, '2026-04-01'));
  assert.equal(statusText(), '', 'after a conflict');
});

test('a changed recipe that turns out to be removed on another device is not said to be planned', () => {
  show({ entries: [entry('a', '2026-03-04')] });
  press(button(/^Change day/));
  change('Day', '2026-03-06');
  press(button('Save'));
  assert.match(statusText(), /"Soup" is planned for Friday 6 March 2026/);
  elsewhere(entry('b', '2026-03-05', cake));
  assert.equal(statusText(), '');
});

test('a message goes away when the user goes to another week', () => {
  show({ entries: [entry('a', '2026-03-04')] });
  press(button(/^Remove/));
  assert.match(statusText(), /"Soup" was removed/);
  press(button('Next week'));
  assert.equal(statusText(), '');
});

test('back at this week, by either button, the week follows today again', () => {
  for (const back of ['This week', 'Previous week']) {
    mock.timers.setTime(new Date(2026, 2, 8, 12).getTime());
    show();
    press(button('Next week'));
    press(button(back));
    assert.equal(dayNames()[6], 'Sunday8 MarToday');
    mock.timers.setTime(new Date(2026, 2, 9, 0, 1).getTime());
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    assert.equal(dayNames()[0], 'Monday9 MarToday', back);
    cleanup();
  }
});

test('today is right when the window gets focus again', () => {
  show();
  mock.timers.setTime(new Date(2026, 2, 5, 8).getTime());
  act(() => void window.dispatchEvent(new Event('focus')));
  assert.equal(dayNames()[3], 'Thursday5 MarToday');
});

test('a wrong day takes focus and is described by its error, also with wrong servings', () => {
  show({ entries: [entry('a', '2026-03-04')] });
  press(button(/^Change day/));
  change('Day', '');
  change('Servings', '0');
  press(button('Save'));
  const field = screen.getByLabelText('Day');
  assert.ok(document.activeElement === field, 'the day has focus');
  assert.equal(field.getAttribute('aria-invalid'), 'true');
  assert.equal(document.getElementById(field.getAttribute('aria-describedby')).textContent, 'Choose a day.');
  assert.deepEqual(changes, []);
});

test('focus goes to the day also when a mouse click does not focus its button, as in Safari', () => {
  const { Close, Escape, backdrop } = WAYS_TO_CLOSE;
  for (const close of [() => clickOn(button(/^Soup/)), Close, Escape, backdrop]) {
    show();
    clickOn(button('Add a recipe to Friday 6 March 2026'));
    close();
    assert.equal(focused(), 'Add a recipe to Friday 6 March 2026');
    cleanup();
  }
});

test('the same message twice is a new element, so that a screen reader reads it again', () => {
  show();
  const planSoup = () => {
    press(button('Add a recipe to Friday 6 March 2026'));
    press(within(screen.getByRole('dialog')).getByRole('button', { name: /^Soup/ }));
    return screen.getByText(/^"Soup" is planned for/);
  };
  const first = planSoup();
  const region = first.closest('[role="status"]');
  const text = first.textContent;
  const second = planSoup();
  assert.equal(second.textContent, text);
  assert.ok(second !== first, 'a new element');
  assert.ok(second.closest('[role="status"]') === region, 'in the live region that was there before');
});

test('from a recipe: the message names the day in the locale, and the servings', () => {
  const messageFor = (language, options) => {
    Object.defineProperty(navigator, 'language', { value: language, configurable: true });
    const calls = showPlanDialog(options);
    press(button('Add to meal plan'));
    cleanup();
    assert.equal(calls.notified.length, 1);
    return calls.notified[0];
  };
  assert.equal(messageFor('en-US'), 'Planned for Wednesday, March 4, for 6 servings.');
  assert.equal(messageFor('en-US', { servings: 1 }), 'Planned for Wednesday, March 4, for 1 serving.');
  assert.equal(messageFor('de-DE'), 'Planned for Mittwoch, 4. März, for 6 servings.');
  assert.equal(
    messageFor('en-US', { entries: [entry('old', '2025-06-01'), ...many(199, '2026-04-01')] }),
    'Planned for Wednesday, March 4, for 6 servings. The plan was full, so 1 recipe planned more than 8 weeks ago was removed.'
  );
});

test('a click in a dialog, or outside it, does not reach what the dialog is rendered in', () => {
  let reached = 0;
  let closed = 0;
  const Host = () =>
    h('div', { onClick: () => reached++ }, h(PlanRecipeDialog, { recipe: soup, servings: 4, plan: useFakePlan([]), onClose: () => closed++, notify: noop }));
  render(h(Host));
  clickOn(screen.getByLabelText('Servings'));
  clickOn(screen.getByRole('dialog'));
  assert.deepEqual([reached, closed], [0, 1]);
});

test('from a recipe: nothing can be added to a plan that failed to load', () => {
  const calls = showPlanDialog({ plan: { status: 'failed', problem: 'No connection.' } });
  assert.equal(button('Add to meal plan').disabled, true);
  fireEvent.submit(document.querySelector('form'));
  assert.deepEqual(changes, []);
  assert.deepEqual(calls, { notified: [], closed: 0 });
});

// Pasted text is written by strangers. Whatever it holds, parsePastedRecipe must not throw, must
// stay fast, and must give only plain text within the API's limits.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePastedRecipe } from '../src/utils/parsePastedRecipe.ts';
import { PASTE_LIMITS, RECIPE_LIMITS as L } from '../src/utils/pastedLimits.ts';
import { RECIPE_CATEGORIES, RECIPE_DIFFICULTIES } from '../src/types/recipe.ts';

const recipe = (fields) => ({
  '@type': 'Recipe',
  name: 'Lantern Soup',
  recipeIngredient: ['1 cup water'],
  recipeInstructions: ['Boil.'],
  ...fields,
});
const parse = (value) => parsePastedRecipe(typeof value === 'string' ? value : JSON.stringify(value));
const draftOf = (value) => {
  const result = parse(value);
  assert.equal(result.ok, true, result.message);
  assertSafe(result);
  return result.draft;
};

const DRAFT_FIELDS = new Set([
  'title', 'description', 'category', 'difficulty', 'prepTime', 'cookTime', 'servings', 'tags',
  'ingredients', 'steps', 'notes', 'imageUrl', 'sourceUrl',
]);
const NOT_ALLOWED = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF\p{Cs}]/u;

/** One text field: plain, normalised, visible, trimmed and within its limit. */
function assertText(text, max, { empty = false, lines = false } = {}) {
  assert.equal(typeof text, 'string');
  assert.ok(text.length <= max, `${text.length} > ${max}`);
  assert.ok(empty || text.length > 0, 'empty text');
  assert.doesNotMatch(text, NOT_ALLOWED);
  assert.doesNotMatch(text, /<[a-z/!?]/i);
  assert.equal(text, text.trim());
  assert.equal(text, text.normalize('NFC'));
  assert.doesNotMatch(text, /[^\S\n]{2}/);
  if (!lines) assert.ok(!text.includes('\n'));
}

function assertInteger(value, { min, max }) {
  assert.ok(Number.isInteger(value) && value >= min && value <= max, String(value));
}

/** Everything a result must hold to, whatever the input was. */
function assertSafe(result) {
  if (!result.ok) {
    assert.equal(typeof result.message, 'string');
    return;
  }
  const { draft, warnings } = result;
  assert.equal(Object.getPrototypeOf(draft), Object.prototype);
  for (const key of Object.keys(draft)) assert.ok(DRAFT_FIELDS.has(key), key);
  if ('title' in draft) assertText(draft.title, L.MaxTitleLength);
  if ('description' in draft) assertText(draft.description, PASTE_LIMITS.descriptionLength);
  if ('notes' in draft) assertText(draft.notes, L.MaxNotesLength, { lines: true });
  if ('category' in draft) assert.ok(RECIPE_CATEGORIES.includes(draft.category));
  if ('difficulty' in draft) assert.ok(RECIPE_DIFFICULTIES.includes(draft.difficulty));
  if ('prepTime' in draft) assertInteger(draft.prepTime, L.PrepTime);
  if ('cookTime' in draft) assertInteger(draft.cookTime, L.CookTime);
  if ('servings' in draft) assertInteger(draft.servings, L.Servings);
  assert.ok((draft.steps ?? []).length <= L.MaxSteps);
  for (const step of draft.steps ?? []) assertText(step, L.MaxStepLength);
  assert.ok((draft.tags ?? []).length <= L.MaxTags);
  for (const tag of draft.tags ?? []) {
    assertText(tag, L.MaxTagLength);
    assert.ok(!tag.includes(','));
  }
  assert.ok((draft.ingredients ?? []).length <= L.MaxIngredients);
  for (const row of draft.ingredients ?? []) {
    assert.deepEqual(Object.keys(row).sort(), ['amount', 'id', 'item', 'unit']);
    assertText(row.id, L.MaxIngredientFieldLength);
    assertText(row.amount, L.MaxIngredientFieldLength, { empty: true });
    assertText(row.unit, L.MaxIngredientFieldLength, { empty: true });
    assertText(row.item, L.MaxIngredientFieldLength);
  }
  for (const link of [draft.imageUrl, draft.sourceUrl].filter((l) => l !== undefined)) {
    const url = new URL(link);
    assert.equal(url.protocol, 'https:');
    assert.equal(url.username + url.password, '');
    assert.ok(link.length <= L.MaxUrlLength);
  }
  for (const warning of warnings) assert.match(warning, /^[\x20-\x7E]{1,120}$/);
}

test('markup, scripts and event handlers come out as plain text', () => {
  const title = (name) => draftOf(recipe({ name })).title;
  assert.equal(title('Soup<script>alert(1)</script>'), 'Soup');
  assert.equal(title('Soup <img src=x onerror="alert(1)">'), 'Soup');
  assert.equal(title('<b title="a > b">Soup</b><!-- <i>hidden</i> -->'), 'Soup');
  assert.equal(title('<style>p{}</style>Soup'), 'Soup');
  assert.equal(title('Soup <3, under < 5 and > 2'), 'Soup <3, under < 5 and > 2');
  const plain = draftOf('Soup\nIngredients\n1 onion<svg onload=alert(1)>\nMethod\n<script>alert(1)</script>Chop <iframe src="javascript:x">it.');
  assert.equal(plain.ingredients[0].item, 'onion');
  assert.deepEqual(plain.steps, ['Chop it.']);
});

test('escaped markup never comes back as markup', () => {
  const title = (name) => draftOf(recipe({ name })).title;
  assert.equal(title('Soup &lt;script&gt;alert(1)&lt;/script&gt;'), 'Soup');
  assert.equal(title('Soup &amp;lt;img src=x onerror=alert(1)&amp;gt;'), 'Soup');
  assert.equal(title('Soup &amp;amp;lt;b&amp;amp;gt;hot'), 'Soup hot');
  // Tags go before entities are decoded, so an escaped '<' cannot swallow the text up to a real tag.
  assert.equal(title('Keep on &lt;medium heat <b>now</b>'), 'Keep on medium heat now');
  const tricks = [
    '<<\u212A',
    '&#60;script&#62;x', '&#x3c;script&#x3e;x', '&amp;amp;amp;lt;script&amp;amp;amp;gt;x',
    '<scr<b>ipt>x', '<<b>script>x', '<<<script', '&lt;<b></b>script&gt;x', '<\u200Bscript>x', '&lt;&#8203;script',
    '<&#8203;script', '<\u212A', '<\0img src=x>', '<scr\u00ADipt>x', '&lt;&lt;&lt;a', '<!-<!-- x', '<a "<b \'<c',
  ];
  for (const trick of tricks) {
    draftOf(recipe({ name: `Soup ${trick}`, recipeInstructions: [`Boil ${trick}`], keywords: `a${trick}` }));
    assertSafe(parse(`Soup ${trick}\nIngredients\n1 onion ${trick}\nMethod\nBoil ${trick}`));
  }
});

test('control, bidirectional, zero-width and unpaired characters are removed; text is NFC', () => {
  const title = (name) => draftOf(recipe({ name })).title;
  assert.equal(title('So\u0000u\u001Bp\u0085 \u009Fhot'), 'Soup hot');
  assert.equal(title('\u202ESoup\u2066 \u200Bho\u200Dt\uFEFF\u00AD'), 'Soup hot');
  assert.equal(title('Soup \uD83D hot \uDE00'), 'Soup hot');
  assert.equal(title('Soup \u{E0041}\u{1F35C}'), 'Soup \u{1F35C}');
  assert.equal(title('Cafe\u0301\t\n  soup\u00A0 '), 'Caf\u00E9 soup');
  assert.equal(title(`Z${'\u0301'.repeat(500)}algo`).length <= 14, true);
});

test('only https links without sign-in details and within the length are kept', () => {
  const accepted = 'https://example.com/a?b=1';
  assert.equal(draftOf(recipe({ url: accepted, image: accepted })).sourceUrl, accepted);
  const longest = `https://example.com/${'a'.repeat(L.MaxUrlLength - 20)}`;
  assert.equal(draftOf(recipe({ url: longest })).sourceUrl, longest);
  const refused = [
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\nscript:alert(1)', 'data:text/html,<script>1</script>',
    'http://example.com', 'https://user:pw@example.com', 'https://user@example.com', '//example.com/x', '/x',
    'https://', 'https://exa mple.com', 'https://example.com/\u202Egpj.exe', 'https:\\\\example.com', 'ftp://example.com',
    'blob:https://example.com/1', 'https&#58;//u:p@example.com', `${longest}a`, `https://example.com/${'\u00E9'.repeat(1000)}`,
    // Too long as typed, as the API counts it, though its stored form would be short.
    'https://:pw@example.com', `https://example.com/${'./'.repeat(L.MaxUrlLength / 2)}`,
    'ht\ttps://example.com', 'https://example.com/"onerror="x',
  ];
  for (const link of refused) {
    const result = parse(recipe({ url: link, image: { url: link } }));
    assertSafe(result);
    assert.equal(result.draft.sourceUrl, undefined, link);
    assert.equal(result.draft.imageUrl, undefined, link);
    assert.deepEqual(result.warnings, ['A link was left out: only complete https links are accepted.'], link);
  }
});

test('prototype keys and inherited properties have no effect', () => {
  const paste = `{"@type":"Recipe","name":"Soup","recipeIngredient":["1 egg"],"recipeInstructions":["Boil."],
    "__proto__":{"polluted":true,"description":"from proto","isAdmin":true},
    "constructor":{"prototype":{"polluted":true}},"toString":"x","hasOwnProperty":"x"}`;
  const draft = draftOf(paste);
  assert.deepEqual(Object.keys(draft).sort(), ['ingredients', 'steps', 'title']);
  assert.equal({}.polluted, undefined);
  assert.equal(draft.polluted, undefined);

  // Only an object's own properties count, even were something to have polluted the prototype.
  Object.defineProperty(Object.prototype, 'description', { value: 'inherited', configurable: true, enumerable: false, writable: true });
  try {
    assert.equal(Object.hasOwn(draftOf(recipe({})), 'description'), false);
  } finally {
    delete Object.prototype.description;
  }
  draftOf(recipe({ keywords: ['__proto__', 'constructor'], recipeCategory: '__proto__', difficulty: 'constructor' }));
  assertSafe(parse('constructor\n__proto__: 4\nconstructor: x\nIngredients\ntoString\nMethod\n&constructor; &__proto__;'));
});

test('wrong types everywhere are survived', () => {
  const values = [null, true, 0, -1, 1e308, '', 'x', [], [[]], [null], {}, { text: {} }, { itemListElement: null }, [[['x']]], { '@type': 'HowToSection' }];
  const fields = [
    '@type', 'name', 'description', 'recipeIngredient', 'ingredients', 'recipeInstructions', 'prepTime', 'cookTime', 'totalTime',
    'recipeYield', 'keywords', 'recipeCategory', 'difficulty', 'image', 'url', 'mainEntityOfPage', '@graph', 'mainEntity',
  ];
  for (const field of fields) for (const value of values) assertSafe(parse(recipe({ [field]: value })));
  for (const value of [null, 1, {}, [], true, Symbol('x'), () => 1]) assert.equal(parsePastedRecipe(value).ok, false);
});

test('the size cap counts UTF-8 bytes and is checked first', () => {
  const tooBig = 'That is too much text to read (the limit is 2 MB). Paste only the recipe.';
  const base = 'Soup\nIngredients\n1 egg\nMethod\nBoil.\n';
  const padded = (char, bytes) => base + char.repeat(Math.floor((PASTE_LIMITS.inputBytes - base.length) / bytes));
  assert.equal(parse(padded(' ', 1)).ok, true);
  assert.equal(parse(`${padded(' ', 1)}  `).message, tooBig);
  assert.equal(parse(padded('\u20AC', 3)).ok, true);
  assert.equal(parse(`${padded('\u20AC', 3)}\u20AC`).message, tooBig);
});

test('deep nesting is refused before it is parsed', () => {
  const broken = /broken and could not be read/;
  assert.match(parse('['.repeat(1_000_000)).message, broken);
  assert.match(parse(`${'['.repeat(65)}${']'.repeat(65)}`).message, broken);
  assert.match(parse('{"a":'.repeat(100_000) + '1' + '}'.repeat(100_000)).message, broken);
  let steps = { text: 'Deep.' };
  for (let i = 0; i < 25; i++) steps = { '@type': 'HowToSection', itemListElement: [steps] };
  assert.deepEqual(draftOf(recipe({ recipeInstructions: steps })).steps, ['Deep.']);
  // Brackets inside strings are text, not nesting.
  assert.equal(draftOf(recipe({ name: `Soup \\" ${'['.repeat(100)}` })).title.length > 100, true);
});

test('the work on JSON is capped', () => {
  const cut = 'The paste was very long, so its end was not read.';
  const nodes = parse(recipe({ recipeInstructions: [...Array(PASTE_LIMITS.jsonNodes).fill(''), 'Boil.'] }));
  assert.equal(nodes.ok, true);
  assert.equal(nodes.draft.steps, undefined);
  assert.ok(nodes.warnings.includes(cut));
  const script = (value) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
  const filler = (n) => script({ '@type': 'WebPage' }).repeat(n);
  assert.equal(parse(filler(PASTE_LIMITS.scriptBlocks - 1) + script(recipe({}))).ok, true);
  assert.equal(parse(filler(PASTE_LIMITS.scriptBlocks) + script(recipe({}))).ok, false);
  const long = `Soup\nIngredients\n1 egg\nMethod\nBoil.\nNotes\n${'x\n'.repeat(PASTE_LIMITS.textLines)}`;
  assert.ok(parse(long).warnings.includes(cut));
  const late = `Soup\nIngredients\n1 egg\nNutrition\n${'x\n'.repeat(PASTE_LIMITS.textLines)}Method\nBoil.`;
  assert.equal(parse(late).draft.steps, undefined);
});

test('a paste never appears in a warning or a message', () => {
  const marker = 'zqxmarker';
  const result = parse(recipe({
    name: marker.repeat(50), description: `${marker} `.repeat(100), url: `http://${marker}.com`, keywords: marker.repeat(9),
    recipeIngredient: Array(300).fill(marker.repeat(50)), recipeInstructions: [`${marker}:`, marker.repeat(500)], cookTime: 'P900D', recipeYield: '999',
  }));
  assert.ok(result.warnings.length >= 9, String(result.warnings.length));
  for (const text of [...result.warnings, parse(`{"${marker}": `).message, parse(marker).message]) {
    assert.ok(!text.includes(marker));
  }
});

test('worst-case inputs near the size cap stay fast', (t) => {
  const size = PASTE_LIMITS.inputBytes - 500;
  const fill = (unit, bytes = size) => unit.repeat(Math.floor(bytes / Buffer.byteLength(unit)));
  const plain = (body) => `Soup\nIngredients\n1 egg\nMethod\nBoil.\n${body}`;
  const units = [
    '<', '<a', '<a "', "<a '>", '<a ">"\'>\'', '<a>', '</', '<!--', '<script>', '<script ', '<style>', '<p>', '&', '&amp;', '&lt;', '&#', '&#60;a',
    '&amp;amp;lt;a ', ' ', '\t', '\n', 'x\n', '1\n', '1 ', '1/', '1 1/2 ', '1-', '9', '\u00BD', ':', 'a:', 'a: ', '-', '- ', '* ', '#', '*_', '[ ] ',
    '|', '1|', 'Prep: 1 min|', 'Ingredients\n', 'Method\n1.\n', 'Step 1\n', '1. a\nb\n', '\u0301', '\u0301\u0327', '\u0327\u0301', 'e\u0301', '\u1100\u1161',
    '\uFDFA', '\u200B', '\u0301\u200B', '\u{1F35C}', '(', '(a', '{', '[', '["', '\\"', '{"a":', 'a,', '\r', '\u2028', '<\u200B', '<li>1 egg', '<td>',
    '1<b>', '1\u200B', '1<b>\u200B', '1 and ', '1 and 1/2 ', '1 1', '\u00B9', '\u00B9/\u2082', '<a\n', '<a "\n', '<a >\n<a ', '<a ">\n', '1 egg\nServes 1\n', 'Cook time\n', 'or 1 ', 'plus ',
    '<![CDATA[', '//<![CDATA[ ', ']]>', 'For the pie\n', '(c) ', 'copyright\n',
  ];
  const cases = units.flatMap((unit) => [
    [`text ${unit}`, plain(fill(unit))],
    [`bare ${unit}`, fill(unit)],
    [`notes ${unit}`, plain(`Notes\n${fill(unit)}`)],
    [`field ${unit}`, JSON.stringify(recipe({ name: fill(unit, size / 6), keywords: fill(unit, size / 6), recipeInstructions: fill(unit, size / 6) })).slice(0, size)],
    [`html ${unit}`, `<html>${fill(unit)}<script type="application/ld+json">{}</script>`],
  ]);
  cases.push(
    ['unclosed ld+json blocks', fill('<script type="application/ld+json">')],
    ['ld+json blocks', fill('<script type="application/ld+json">[]</script>')],
    ['array of empties', `{"@type":"Recipe","recipeIngredient":[${fill('"",')}""]}`],
    ['array of recipes', `[${fill('{"@type":"Recipe","name":"a"},')}{}]`],
    ['array of lines', `{"@type":"Recipe","recipeIngredient":[${fill('"1 cup a",')}""]}`],
    ['nested arrays', `[${fill(`${'['.repeat(60)}1${']'.repeat(60)},`)}1]`],
    ['spaces before CDATA', `//${fill(' ')}<![CDATA[{}`],
    ['spaces after CDATA', `//<![CDATA[${fill(' ')}{}${fill(' ', 100)}//]]>`],
    ['opened on every line, one > at the end', plain(`${fill('<a\n')}>`)],
    ['quoted on every line, one > at the end', plain(`${fill('<a "\n')}>`)],
    ['mixed marks, one > at the end', plain(`${fill('<a "\'')}>`)]
  );
  let worst = ['', 0];
  for (const [name, input] of cases) {
    const started = performance.now();
    const result = parsePastedRecipe(input);
    const took = performance.now() - started;
    if (took > worst[1]) worst = [name, took];
    assert.ok(took < 5000, `${JSON.stringify(name)} took ${Math.round(took)} ms`);
    assertSafe(result);
  }
  t.diagnostic(`${cases.length} inputs; slowest ${JSON.stringify(worst[0])}: ${Math.round(worst[1])} ms`);
});

test('a comment ends at --!> as well as at -->, as it does in a browser', () => {
  for (const comment of ['<!-- <img src=x onerror=alert(1)> -->', '<!-- <img src=x onerror=alert(1)> --!>']) {
    const draft = draftOf(recipe({ name: `Pie${comment} two`, recipeInstructions: [`Mix.${comment} Bake.<!-- ad --> Cool.`] }));
    assert.equal(draft.title, 'Pie two');
    assert.deepEqual(draft.steps, ['Mix. Bake. Cool.']);
  }
});

test('a long run of one mark in the middle of a line stays fast in every section', () => {
  // Work that grows with the square of the run takes far over the limit at this length, and a
  // failure still shows within a minute.
  const run = (unit) => `a${unit.repeat(Math.floor(300_000 / Buffer.byteLength(unit)))}x`;
  const places = {
    title: (line) => `${line}\nIngredients\n1 egg\nMethod\nBoil.`,
    intro: (line) => `Soup\n${line}\nIngredients\n1 egg\nMethod\nBoil.`,
    ingredient: (line) => `Soup\nIngredients\n1 egg\n${line}\nMethod\nBoil.`,
    step: (line) => `Soup\nIngredients\n1 egg\nMethod\nBoil.\n${line}`,
    note: (line) => `Soup\nIngredients\n1 egg\nMethod\nBoil.\nNotes\n${line}`,
    ignored: (line) => `Soup\nIngredients\n1 egg\nMethod\nBoil.\nNutrition\n${line}`,
    label: (line) => `Soup\nServings: ${line}\nCook time: ${line}\nTags: ${line}\nIngredients\n1 egg\nMethod\nBoil.`,
  };
  const units = ['*', '* ', ' *', '#', '_', ':', ': ', ' ', '-', '- ', '.', ')', '(', '/', ',', '|', '1', '1 ', '\u00BD', '\u2022', '\u200B', '<', '>', '&'];
  for (const [place, page] of Object.entries(places)) {
    for (const unit of units) {
      const started = performance.now();
      const result = parsePastedRecipe(page(run(unit)));
      const took = performance.now() - started;
      assert.ok(took < 5000, `${place} with ${JSON.stringify(unit)} took ${Math.round(took)} ms`);
      assertSafe(result);
    }
  }
});

test('random mutations never throw and always give a safe result', () => {
  // A fixed seed, so a failure can be repeated.
  let state = 20261222;
  const random = (n) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((state / 0x80000000) * n);
  };
  const seeds = [
    JSON.stringify(recipe({
      description: 'Warm &amp; calm.', prepTime: 'PT10M', cookTime: 'PT1H', totalTime: 'PT2H', recipeYield: ['4', '4 bowls'], keywords: 'a, b,c',
      recipeCategory: 'Dinner', image: ['https://example.com/a.jpg'], url: 'https://example.com/r',
      recipeInstructions: [{ '@type': 'HowToSection', name: 'One', itemListElement: [{ '@type': 'HowToStep', text: 'Boil <b>it</b>.' }] }, 'Serve.'],
    })),
    `<!doctype html><html><script type="application/ld+json">${JSON.stringify({ '@graph': [recipe({})] })}</script><p>x</p></html>`,
    'Soup\nA short line about this soup.\nPrep time: 20 minutes\nServes 4\nIngredients\n- 1\u00BD cups milk\n2-3 cloves garlic\nInstructions\n1. Boil.\n2. Serve.\nNotes\nKeep cool.\nSource: https://example.com/x',
  ];
  const pieces = [
    '<', '>', '"', "'", '&', ';', '<script>', '</script>', '&lt;', '&amp;', '&#0;', '&#xD800;', '&#x110000;', '<!--', '-->', '{', '}', '[', ']', ',', ':', '\\',
    '\\u0000', '\\ud83d', '\0', '\n', '\r\n', '\u202E', '\u200B', '\uD83D', '\uDE00', '\u{1F35C}', '\u0301', '\u00BD', '\u2044', '\u212A', '9'.repeat(30), '1/0', '-1', '1e999',
    '"__proto__":', '"constructor":', 'null', 'javascript:', 'https://', '@', 'Ingredients\n', 'Method:', 'Notes\n', 'Step 1', 'x'.repeat(2500), '\u0130', ' ',
  ];
  let read = 0;
  for (let round = 0; round < 8000; round++) {
    let text = seeds[random(seeds.length)];
    for (let edits = 1 + random(6); edits > 0; edits--) {
      const at = random(text.length + 1);
      const kind = random(4);
      if (kind === 0) text = text.slice(0, at) + text.slice(at + 1 + random(20));
      else if (kind === 1) text = text.slice(0, at) + text.slice(at, at + random(60)).repeat(2) + text.slice(at);
      else text = text.slice(0, at) + pieces[random(pieces.length)] + text.slice(at);
    }
    let result;
    try {
      result = parsePastedRecipe(text);
      assertSafe(result);
    } catch (err) {
      throw new Error(`round ${round}: ${JSON.stringify(text.slice(0, 1500))}`, { cause: err });
    }
    if (result.ok) read++;
  }
  // Most must still be read, or the checks above looked at nothing.
  assert.ok(read > 3000, `only ${read} were read`);
});

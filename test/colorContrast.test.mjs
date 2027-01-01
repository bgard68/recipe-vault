// The contrast of the app's colours, computed from the stylesheets in both themes: 4.5:1 for text,
// 3:1 for icons and the outlines of controls (WCAG 2.1, 1.4.3 and 1.4.11).
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { readRules, styleOf } from './support/stylesheet.mjs';

const TEXT = 4.5;
const CONTROL = 3;

const styles = readRules('styles.css');
const light = styleOf(styles, ':root');
const THEMES = { light, dark: { ...light, ...styleOf(styles, "[data-theme='dark']") } };

/** A CSS colour as [red, green, blue, alpha], or null for one this cannot read, such as a gradient. */
function parse(value, theme) {
  const color = value.replace(/var\((--[\w-]+)\)/g, (_, name) => {
    assert.ok(theme[name], `${name} is not defined`);
    return theme[name];
  });
  if (color === 'transparent' || color === 'none') return [0, 0, 0, 0];
  const mix = color.match(/^color-mix\(in srgb, (\S+) (\d+)%, transparent\)$/);
  if (mix) return [...parse(mix[1], theme).slice(0, 3), Number(mix[2]) / 100];
  const rgba = color.match(/^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/);
  if (rgba) return rgba.slice(1).map(Number);
  const hex = color.match(/^#([\da-f]{3}|[\da-f]{6})$/i)?.[1];
  if (!hex) return null;
  const digits = hex.length === 3 ? [...hex].map((d) => d + d) : hex.match(/../g);
  return [...digits.map((pair) => parseInt(pair, 16)), 1];
}

const over = ([r, g, b, alpha], behind) => [r, g, b].map((c, i) => c * alpha + behind[i] * (1 - alpha));

function luminance(color) {
  const [r, g, b] = color.map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Of `color` on `background`, itself on `page` where it is see-through. */
function contrast(color, background, theme, page = 'var(--surface)') {
  const behind = over(parse(background, theme), parse(page, theme));
  const [lighter, darker] = [luminance(over(parse(color, theme), behind)), luminance(behind)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Fails with every pair that is too low, not only the first. */
function assertContrast(pairs, minimum) {
  const low = [];
  for (const [themeName, theme] of Object.entries(THEMES)) {
    for (const [name, color, background] of pairs) {
      const ratio = contrast(color, background, theme);
      if (ratio < minimum) low.push(`${themeName}: ${name} on ${background} is ${ratio.toFixed(2)}`);
    }
  }
  assert.deepEqual(low, [], `under ${minimum}:1`);
}

const PAGE = 'var(--bg)';
const SURFACE = 'var(--surface)';
const MUTED = 'var(--surface-muted)';
const textOf = (selector, ...backgrounds) => backgrounds.map((on) => [selector, styleOf(styles, selector).color, on]);

test('the ratio is computed as WCAG defines it', () => {
  assert.equal(contrast('#000', '#fff', light), 21);
  assert.equal(contrast('#767676', '#ffffff', light).toFixed(2), '4.54');
  assert.equal(contrast('rgba(0, 0, 0, 0.4)', '#fff', light), contrast('#999', '#fff', light));
});

test('text has enough contrast in every rule that sets both its colour and its background', () => {
  const pairs = [];
  // legal.css has colours of its own, and paper is not a theme.
  for (const file of readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.css') && f !== 'legal.css')) {
    for (const { within, selectors, style } of readRules(file)) {
      if (within === '@media print' || !style.color || !style.background) continue;
      const background = parse(style.background, light);
      if (background === null || background[3] === 0) continue;
      pairs.push([`${file} ${selectors.join(', ')}`, style.color, style.background]);
    }
  }
  assert.ok(pairs.length > 15, 'the rules were found');
  assertContrast(pairs, TEXT);
});

test('white text keeps its contrast where only the background changes', () => {
  const white = (selector) => [selector, '#fff', styleOf(styles, selector).background];
  assertContrast([white('.btn-primary:hover:not(:disabled)'), white('.step-row.is-checked .step-num')], TEXT);
});

test('text with no background of its own has enough contrast on the surfaces it is on', () => {
  assertContrast(
    [
      ...['--text', '--text-muted'].flatMap((name) => [PAGE, SURFACE, MUTED].map((on) => [name, `var(${name})`, on])),
      ...textOf('::placeholder', PAGE, SURFACE),
      ...textOf('.rating-badge', SURFACE),
      ...textOf('.title-link-btn:hover', SURFACE),
      ...textOf('.source-link', SURFACE),
      ...textOf('.text-link', PAGE, SURFACE, MUTED),
      ...textOf('.notes-box h4', styleOf(styles, '.notes-box').background),
      ...textOf('.btn-danger-outline', PAGE, SURFACE, 'var(--danger-soft)'),
      ...textOf('.step-row.is-checked', PAGE, MUTED),
      ...textOf('.storage-badge.mode-cosmos', PAGE),
      ...textOf('.storage-badge.mode-postgres', PAGE),
    ],
    TEXT
  );
});

test('the sign-in card, whose colors are the same in both themes, has enough contrast on a photo', () => {
  const rules = readRules('signIn.css');
  const card = styleOf(rules, '.sign-in-card').background;
  const page = styleOf(rules, '.sign-in-page');
  const primary = styleOf(rules, '.sign-in-card .btn-primary');
  const [from, to] = primary.background.match(/#[\da-f]{6}/g);
  const [hoverFrom, hoverTo] = styleOf(rules, '.sign-in-card .btn-primary:hover:not(:disabled)').background.match(/#[\da-f]{6}/g);
  const restarting = styleOf(rules, ".sign-in-card .btn-secondary[aria-disabled='true']");
  const low = [];
  for (const [themeName, colors] of Object.entries(THEMES)) {
    const theme = { ...colors, ...page };
    for (const [color, on, minimum] of [
      ...['--text', '--text-muted', '--teal', '--accent-hover'].map((name) => [`var(${name})`, card, TEXT]),
      ...['--teal', '--text-muted'].map((name) => [`var(${name})`, 'var(--surface)', TEXT]),
      ...[from, to, hoverFrom, hoverTo].map((on) => [primary.color, on, TEXT]),
      ['var(--danger)', 'var(--danger-soft)', TEXT],
      ['var(--teal)', styleOf(rules, '.sign-in-card .btn-secondary:hover').background, TEXT],
      [page.color, styleOf(rules, '.password-show').background, TEXT],
      [page.color, styleOf(rules, '.password-show:active').background, TEXT],
      [restarting.color, restarting.background, TEXT],
      [primary['border-color'], card, CONTROL],
    ]) {
      // The darkest that a photo can be behind the card.
      const ratio = contrast(color, on, theme, '#000');
      if (ratio < minimum) low.push(`${themeName}: ${color} on ${on} is ${ratio.toFixed(2)}`);
    }
  }
  assert.deepEqual(low, []);
});

test('text is not made fainter with opacity, which these ratios would miss', () => {
  const faint = readdirSync(new URL('../src/', import.meta.url))
    .filter((file) => file.endsWith('.css'))
    .flatMap(readRules)
    .filter(({ style }) => style.opacity !== undefined && Number(style.opacity) < 1)
    .flatMap(({ selectors }) => selectors);
  // A disabled control needs no contrast, and the real checkbox is drawn by .custom-checkbox.
  const disabled = /:disabled|\[aria-disabled='true'\]/;
  assert.deepEqual(faint.filter((selector) => !disabled.test(selector)), ['.check-item input']);
});

test('printed text is dark on white paper, printed from the dark theme too', () => {
  const PRINT = '@media print';
  const paper = styleOf(styles, ':root', PRINT);
  // The same specificity as the dark theme's rule, so it has to come after it.
  const place = (selector, within) => styles.findIndex((r) => r.within === within && r.selectors.includes(selector));
  assert.ok(place(':root', PRINT) > place("[data-theme='dark']", ''));

  const printed = [
    ...['.ing-measure', '.check-item.is-checked', '.step-row.is-checked', '.detail-description', '.stat-label', '.tag-chip'],
    ...['.category-pill.inline', '.text-link', '.notes-box h4'],
  ].map((selector) => [selector, styleOf(styles, selector).color]);
  printed.push(['a step number', styleOf(styles, '.step-num', PRINT).color.replace('inherit', 'var(--text)')]);
  for (const [name, theme] of Object.entries(THEMES)) {
    const onPaper = { ...theme, ...paper };
    for (const [selector, color] of printed) {
      for (const background of ['#fff', 'var(--accent-soft)']) {
        const ratio = contrast(color, background, onPaper, '#fff');
        assert.ok(ratio >= TEXT, `${name}: ${selector} on ${background} is ${ratio.toFixed(2)}`);
      }
    }
  }
});

test('the outlines of controls, the stars and the focus ring show in both themes', () => {
  const outline = (selector, rules = styles) => {
    const { border, 'border-color': color } = styleOf(rules, selector);
    return color ?? border.match(/^[\d.]+px solid (.+)$/)[1];
  };
  const outlined = [
    ['.custom-checkbox', SURFACE],
    ['.search-input', PAGE],
    ['.filter-pill', PAGE],
    ['.sort-select', PAGE],
    ['.scaler-btn', MUTED],
    ['.field input', SURFACE],
    ['.ingredient-edit-row input', SURFACE],
    ['.bulk-paste-box textarea', MUTED],
    ['.step-row', SURFACE],
    ['.btn-secondary', MUTED],
    ['.btn-ghost', PAGE],
    ['.btn-danger-outline', PAGE],
  ].map(([selector, on]) => [selector, outline(selector), on]);
  const ring = styleOf(styles, '.check-item input:focus-visible + .custom-checkbox').outline;
  assertContrast(
    [
      ...outlined,
      ['.meal-plan-choice', outline('.meal-plan-choice', readRules('mealPlan.css')), SURFACE],
      ...textOf('.star-btn', SURFACE),
      ...textOf('.star-btn.is-filled', SURFACE),
      ...textOf('.rating-badge svg', SURFACE),
      ['focus ring', ring.match(/^2px solid (.+)$/)[1], SURFACE],
    ],
    CONTROL
  );
});

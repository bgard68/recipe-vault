// Reads the app's stylesheets for tests of what they declare: the DOM used in these tests computes
// no layout and mixes no colours. It covers the CSS written in src/ (flat rules, one level of @
// blocks, no comma inside a selector's brackets), not CSS in general.
import { readFileSync } from 'node:fs';

const oneLine = (text) => text.trim().replace(/\s+/g, ' ');

function declarations(body) {
  const style = {};
  for (const declaration of body.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon > 0) style[declaration.slice(0, colon).trim()] = oneLine(declaration.slice(colon + 1));
  }
  return style;
}

/** The rules of src/<file> in order. `within` is the @ block a rule is in, or ''. */
export function readRules(file) {
  const css = readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  let within = '';
  let selectors = null;
  let text = '';
  for (const character of css) {
    if (character === '{') {
      if (text.trim().startsWith('@')) within = oneLine(text);
      else selectors = text.split(',').map(oneLine);
      text = '';
    } else if (character === '}') {
      if (selectors) rules.push({ within, selectors, style: declarations(text) });
      else within = '';
      selectors = null;
      text = '';
    } else {
      text += character;
    }
  }
  return rules;
}

/** What the rules for exactly this selector declare, later ones over earlier ones. */
export function styleOf(rules, selector, within = '') {
  const matching = rules.filter((rule) => rule.within === within && rule.selectors.includes(selector));
  if (matching.length === 0) throw new Error(`No rule for "${selector}" ${within}`);
  return Object.assign({}, ...matching.map((rule) => rule.style));
}

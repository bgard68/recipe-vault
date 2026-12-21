// Architecture rules for the frontend (src/), checked on the TypeScript AST rather than by regex,
// so a comment or a string that merely mentions an import or a sink is not mistaken for one:
// npm test.
//
//   Layering: src/api/** and src/utils/** are UI-free (no components, hooks or react-dom), and
//   src/hooks/** does not reach up into src/components/**.
//   No HTML or code-string sinks: innerHTML, outerHTML, insertAdjacentHTML,
//   dangerouslySetInnerHTML, document.write/writeln, eval, new Function / Function(...).
//
// Each rule is also run on an in-memory source that breaks it, so a broken walk or parser fails
// here instead of passing every real file.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

/** Every .ts/.tsx file under src/, as a path relative to src/ with forward slashes. */
function sourceFiles(dir = SRC) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [path.relative(SRC, full).split(path.sep).join('/')] : [];
  });
}

function parse(file, text) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

function lineOf(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

/** Every module specifier: import/export ... from, import x = require(), import(), require(). */
function importsOf(sourceFile) {
  const found = [];
  const add = (literal) => found.push({ specifier: literal.text, line: lineOf(sourceFile, literal) });
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      add(node.moduleSpecifier);
    } else if (ts.isExternalModuleReference(node) && ts.isStringLiteral(node.expression)) {
      add(node.expression);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** The src/ top-level folder a relative import lands in ('components', 'hooks', ...), else null. */
function targetLayer(file, specifier) {
  if (!specifier.startsWith('.')) return null;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
  return resolved.startsWith('../') ? null : resolved.split('/')[0];
}

const isReactDom = (specifier) => specifier === 'react-dom' || specifier.startsWith('react-dom/');

/** Layering violations in one file, as "file:line message". */
function layeringViolations(file, sourceFile) {
  const layer = file.split('/')[0];
  const uiFree = layer === 'api' || layer === 'utils';
  if (!uiFree && layer !== 'hooks') return [];
  return importsOf(sourceFile).flatMap(({ specifier, line }) => {
    const target = targetLayer(file, specifier);
    const forbidden =
      target === 'components' || (uiFree && (target === 'hooks' || isReactDom(specifier)));
    return forbidden ? [`src/${file}:${line} src/${layer} must not import '${specifier}'`] : [];
  });
}

const HTML_SINKS = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'dangerouslySetInnerHTML']);

/** HTML and code-string sinks in one file, as "file:line message". */
function sinkViolations(file, sourceFile) {
  const found = [];
  const report = (node, what) => found.push(`src/${file}:${lineOf(sourceFile, node)} uses ${what}`);
  const visit = (node) => {
    // Identifiers cover property access (el.innerHTML), JSX attributes and object-literal props.
    if (ts.isIdentifier(node) && HTML_SINKS.has(node.text)) {
      report(node, node.text);
    } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && HTML_SINKS.has(node.argumentExpression.text)) {
      report(node, node.argumentExpression.text);
    } else if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'document' &&
      (node.name.text === 'write' || node.name.text === 'writeln')
    ) {
      report(node, `document.${node.name.text}`);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
      if (name === 'eval') report(node, 'eval');
      if (name === 'Function' && ts.isIdentifier(callee)) report(node, ts.isNewExpression(node) ? 'new Function' : 'Function(...)');
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

const files = sourceFiles();
const parsed = files.map((file) => ({ file, sourceFile: parse(file, readFileSync(path.join(SRC, file), 'utf8')) }));

test('the walk finds the source tree and the parser finds its imports', () => {
  for (const layer of ['api', 'utils', 'hooks', 'components']) {
    assert.ok(files.some((f) => f.startsWith(`${layer}/`)), `no files found under src/${layer}/`);
  }
  const imports = parsed.flatMap(({ sourceFile }) => importsOf(sourceFile));
  assert.ok(imports.length >= files.length, `only ${imports.length} imports found in ${files.length} files`);
});

test('src/api and src/utils are UI-free, and src/hooks does not import src/components', () => {
  const violations = parsed.flatMap(({ file, sourceFile }) => layeringViolations(file, sourceFile));
  assert.deepEqual(violations, []);
});

test('src/ has no innerHTML, dangerouslySetInnerHTML, document.write, eval or new Function', () => {
  const violations = parsed.flatMap(({ file, sourceFile }) => sinkViolations(file, sourceFile));
  assert.deepEqual(violations, []);
});

test('the layering rule reports each kind of violation with file and line', () => {
  const check = (file, text) => layeringViolations(file, parse(file, text));
  assert.deepEqual(
    check(
      'api/bad.ts',
      [
        "import { RecipeCard } from '../components/RecipeCard';",
        "export { useToast } from '../hooks/useToast';",
        "import { createRoot } from 'react-dom/client';",
        "const lazy = () => import('../components/AuthScreen');",
      ].join('\n')
    ),
    [
      "src/api/bad.ts:1 src/api must not import '../components/RecipeCard'",
      "src/api/bad.ts:2 src/api must not import '../hooks/useToast'",
      "src/api/bad.ts:3 src/api must not import 'react-dom/client'",
      "src/api/bad.ts:4 src/api must not import '../components/AuthScreen'",
    ]
  );
  assert.deepEqual(check('utils/bad.ts', "import x = require('react-dom');"), [
    "src/utils/bad.ts:1 src/utils must not import 'react-dom'",
  ]);
  assert.deepEqual(check('hooks/useBad.ts', "\nimport { AppHeader } from '../components/AppHeader';"), [
    "src/hooks/useBad.ts:2 src/hooks must not import '../components/AppHeader'",
  ]);
  // Allowed: hooks may use hooks, api and utils; a comment or string is not an import.
  assert.deepEqual(
    check(
      'hooks/useFine.ts',
      [
        "import { useToast } from './useToast';",
        "import { loadRecipes } from '../api/recipesApi';",
        "// import { RecipeCard } from '../components/RecipeCard';",
        "const s = \"from '../components/RecipeCard'\";",
      ].join('\n')
    ),
    []
  );
});

test('the sink rule reports each sink with file and line', () => {
  const check = (file, text) => sinkViolations(file, parse(file, text));
  assert.deepEqual(
    check(
      'components/Bad.tsx',
      [
        'el.innerHTML = html;',
        "el['outerHTML'] = html;",
        "el.insertAdjacentHTML('beforeend', html);",
        'const a = <div dangerouslySetInnerHTML={{ __html: html }} />;',
        'document.write(html);',
        'eval(code);',
        'const f = new Function(code);',
        'const g = Function(code);',
        'window.eval(code);',
      ].join('\n')
    ),
    [
      'src/components/Bad.tsx:1 uses innerHTML',
      'src/components/Bad.tsx:2 uses outerHTML',
      'src/components/Bad.tsx:3 uses insertAdjacentHTML',
      'src/components/Bad.tsx:4 uses dangerouslySetInnerHTML',
      'src/components/Bad.tsx:5 uses document.write',
      'src/components/Bad.tsx:6 uses eval',
      'src/components/Bad.tsx:7 uses new Function',
      'src/components/Bad.tsx:8 uses Function(...)',
      'src/components/Bad.tsx:9 uses eval',
    ]
  );
  // Allowed: textContent, a comment or a string naming a sink, and a method merely called write.
  assert.deepEqual(
    check(
      'utils/fine.ts',
      [
        'el.textContent = text;',
        '// never el.innerHTML = text, nor eval(code)',
        "const note = 'no innerHTML here';",
        'stream.write(chunk);',
      ].join('\n')
    ),
    []
  );
});

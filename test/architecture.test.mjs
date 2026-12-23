// Architecture rules for the frontend (src/), checked on the TypeScript AST rather than by regex,
// so a comment or a string that merely mentions an import or a sink is not mistaken for one:
// npm test.
//
//   Layering: src/api/**, src/utils/**, src/types/** and src/data/** are UI-free (no components,
//   hooks, react or react-dom), and src/hooks/** does not reach up into src/components/**.
//   Auth seam: src/components/** imports no src/api/auth* module and no MSAL (use useSession).
//   No HTML or code-string sinks: innerHTML, outerHTML, insertAdjacentHTML,
//   dangerouslySetInnerHTML, document.write/writeln (also as document['write'] or
//   window.document.write), eval, new Function / Function(...) (also through window, globalThis
//   or self), and setTimeout / setInterval given a code string.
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

/** react, react-dom and their subpaths (react/jsx-runtime, react-dom/client, ...). */
const isReact = (specifier) => /^react(-dom)?(\/|$)/.test(specifier);

/** Layers that hold no UI: no React at all, no hooks and no components. */
const UI_FREE_LAYERS = new Set(['api', 'utils', 'types', 'data']);

/** Layering violations in one file, as "file:line message". */
function layeringViolations(file, sourceFile) {
  const layer = file.split('/')[0];
  const uiFree = UI_FREE_LAYERS.has(layer);
  if (!uiFree && layer !== 'hooks') return [];
  return importsOf(sourceFile).flatMap(({ specifier, line }) => {
    const target = targetLayer(file, specifier);
    const forbidden =
      target === 'components' || (uiFree && (target === 'hooks' || isReact(specifier)));
    return forbidden ? [`src/${file}:${line} src/${layer} must not import '${specifier}'`] : [];
  });
}

/** The src/ path a relative import resolves to, without extension, else null. */
function resolvedTarget(file, specifier) {
  if (!specifier.startsWith('.')) return null;
  return path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)).replace(/\.tsx?$/, '');
}

/**
 * Components reach sign-in only through useSession: no src/api/auth* or entra* module and no MSAL. Keeps
 * the auth API behind one seam, so swapping or faking it touches one hook, not every screen.
 */
function authSeamViolations(file, sourceFile) {
  if (!file.startsWith('components/')) return [];
  return importsOf(sourceFile).flatMap(({ specifier, line }) => {
    const target = resolvedTarget(file, specifier);
    const forbidden = (target !== null && /^api\/(auth|entra)[^/]*$/.test(target)) || /^@azure\/msal-/.test(specifier);
    return forbidden ? [`src/${file}:${line} components must not import '${specifier}'; use useSession`] : [];
  });
}

const HTML_SINKS = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'dangerouslySetInnerHTML']);
const DOCUMENT_WRITES = new Set(['write', 'writeln']);
/** Names the global object goes by: window.Function is the same Function. */
const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self']);
/** Timers that compile a string first argument as code. */
const STRING_TIMERS = new Set(['setTimeout', 'setInterval']);

/** The member name of x.name or x['name'] (a string-literal key), else null. */
function memberName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return null;
}

/** True for `document`, and for window.document / globalThis['document'] and the like. */
function isDocument(node) {
  if (ts.isIdentifier(node)) return node.text === 'document';
  return memberName(node) === 'document' && ts.isIdentifier(node.expression) && GLOBAL_OBJECTS.has(node.expression.text);
}

/**
 * The global a callee names: `name` itself, or window.name / globalThis['name'] / self.name.
 * Null for anything else, so obj.setTimeout or stream.write is not mistaken for a global.
 */
function globalName(callee) {
  if (ts.isIdentifier(callee)) return callee.text;
  const name = memberName(callee);
  return name !== null && ts.isIdentifier(callee.expression) && GLOBAL_OBJECTS.has(callee.expression.text) ? name : null;
}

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
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      DOCUMENT_WRITES.has(memberName(node)) &&
      isDocument(node.expression)
    ) {
      report(node, `document.${memberName(node)}`);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
      if (name === 'eval') report(node, 'eval');
      const global = globalName(callee);
      if (global === 'Function') report(node, ts.isNewExpression(node) ? 'new Function' : 'Function(...)');
      const code = node.arguments?.[0];
      if (STRING_TIMERS.has(global) && code && (ts.isStringLiteralLike(code) || ts.isTemplateExpression(code))) {
        report(node, `${global} with a code string`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

const files = sourceFiles();
const parsed = files.map((file) => ({ file, sourceFile: parse(file, readFileSync(path.join(SRC, file), 'utf8')) }));

test('the walk finds the source tree and the parser finds its imports', () => {
  for (const layer of ['api', 'utils', 'types', 'data', 'hooks', 'components']) {
    assert.ok(files.some((f) => f.startsWith(`${layer}/`)), `no files found under src/${layer}/`);
  }
  const imports = parsed.flatMap(({ sourceFile }) => importsOf(sourceFile));
  assert.ok(imports.length >= files.length, `only ${imports.length} imports found in ${files.length} files`);
});

test('src/api, src/utils, src/types and src/data are UI-free, and src/hooks does not import src/components', () => {
  const violations = parsed.flatMap(({ file, sourceFile }) => layeringViolations(file, sourceFile));
  assert.deepEqual(violations, []);
});

test('components do not import src/api/auth* or MSAL: sign-in goes through useSession', () => {
  const violations = parsed.flatMap(({ file, sourceFile }) => authSeamViolations(file, sourceFile));
  assert.deepEqual(violations, []);
});

test('the auth-seam rule reports each forbidden import with file and line, and allows the rest', () => {
  const check = (file, text) => authSeamViolations(file, parse(file, text));
  assert.deepEqual(
    check(
      'components/Bad.tsx',
      [
        "import { signOut } from '../api/authApi';",
        "import { signInWithEntra } from '../api/authEntra.ts';",
        "import type { BackendProbe } from '../api/authBackendProbe';",
        "import { AuthError } from '@azure/msal-browser';",
        "const lazy = () => import('../api/authLocalPreview');",
        "import { getMsal } from '../api/entraClient';",
      ].join('\n')
    ),
    [
      "src/components/Bad.tsx:1 components must not import '../api/authApi'; use useSession",
      "src/components/Bad.tsx:2 components must not import '../api/authEntra.ts'; use useSession",
      "src/components/Bad.tsx:3 components must not import '../api/authBackendProbe'; use useSession",
      "src/components/Bad.tsx:4 components must not import '@azure/msal-browser'; use useSession",
      "src/components/Bad.tsx:5 components must not import '../api/authLocalPreview'; use useSession",
      "src/components/Bad.tsx:6 components must not import '../api/entraClient'; use useSession",
    ]
  );
  // Allowed: other API modules, the hook, a comment; and hooks themselves may import the API.
  assert.deepEqual(
    check(
      'components/Fine.tsx',
      [
        "import type { SampleRestoreMode } from '../api/sampleRestore';",
        "import type { SignInActions } from '../hooks/useSession';",
        "// import { signOut } from '../api/authApi';",
      ].join('\n')
    ),
    []
  );
  assert.deepEqual(check('hooks/useSession.ts', "import { signOut } from '../api/authApi';"), []);
});

test('src/ has no innerHTML, dangerouslySetInnerHTML, document.write, eval, new Function or string timers', () => {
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
  // react itself, in every UI-free layer, including type-only imports and subpaths.
  assert.deepEqual(
    check(
      'api/bad.ts',
      ["import { useState } from 'react';", "import type { ReactNode } from 'react';", "import { jsx } from 'react/jsx-runtime';"].join('\n')
    ),
    [
      "src/api/bad.ts:1 src/api must not import 'react'",
      "src/api/bad.ts:2 src/api must not import 'react'",
      "src/api/bad.ts:3 src/api must not import 'react/jsx-runtime'",
    ]
  );
  assert.deepEqual(check('utils/bad.ts', "import { memo } from 'react';"), ["src/utils/bad.ts:1 src/utils must not import 'react'"]);
  assert.deepEqual(check('types/bad.ts', "import type { Dispatch } from 'react';"), ["src/types/bad.ts:1 src/types must not import 'react'"]);
  assert.deepEqual(
    check('data/bad.ts', ["import { createElement } from 'react';", "import { useToast } from '../hooks/useToast';"].join('\n')),
    ["src/data/bad.ts:1 src/data must not import 'react'", "src/data/bad.ts:2 src/data must not import '../hooks/useToast'"]
  );
  // Hooks may use react; a package merely named like it is not react.
  assert.deepEqual(check('hooks/useFine.ts', "import { useState } from 'react';"), []);
  assert.deepEqual(check('api/fine.ts', "import x from 'react-query-like';"), []);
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

test('the sink rule also sees sinks reached through window, a string key or a timer', () => {
  const check = (file, text) => sinkViolations(file, parse(file, text));
  assert.deepEqual(
    check(
      'components/Bad.tsx',
      [
        'const f = new window.Function(code);',
        "const g = globalThis['Function'](code);",
        "document['write'](html);",
        'window.document.writeln(html);',
        "setTimeout('run()', 10);",
        'window.setInterval(`tick(${n})`, 10);',
        "self.setTimeout(\"go()\");",
      ].join('\n')
    ),
    [
      'src/components/Bad.tsx:1 uses new Function',
      'src/components/Bad.tsx:2 uses Function(...)',
      'src/components/Bad.tsx:3 uses document.write',
      'src/components/Bad.tsx:4 uses document.writeln',
      'src/components/Bad.tsx:5 uses setTimeout with a code string',
      'src/components/Bad.tsx:6 uses setInterval with a code string',
      'src/components/Bad.tsx:7 uses setTimeout with a code string',
    ]
  );
  // Allowed: timers given a function, a member that is not the global one, and a local Function.
  assert.deepEqual(
    check(
      'hooks/useFine.ts',
      [
        'setTimeout(() => run(), 10);',
        'window.setTimeout(run, 10);',
        "scheduler.setTimeout('label', 10);",
        "doc['write'](text);",
        'const h = new types.Function(spec);',
      ].join('\n')
    ),
    []
  );
});

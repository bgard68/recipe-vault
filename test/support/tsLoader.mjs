// A Node module-customization hook that lets `node --test` load the app's own src/ modules,
// hooks and components included, without a bundler or a second test framework.
//
// Node's built-in type stripping already runs plain .ts, but src/ is written for Vite: imports
// leave off the extension, components are .tsx, and modules read import.meta.env. This hook
// covers exactly those three gaps, using the TypeScript compiler the project already has:
// - resolve: a relative specifier with no extension tries .ts, then .tsx, then /index.ts;
// - load: .ts and .tsx files under src/ are transpiled (JSX with the react-jsx runtime);
// - import.meta.env is given an empty object, as Vite would when no VITE_ variables are set, or
//   globalThis.testViteEnv when a test file sets it before importing src/ (see entraEnv.mjs).
// Files outside src/ (node_modules, the tests themselves) are left to Node.
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const SRC_ROOT = pathToFileURL(fileURLToPath(new URL('../../src/', import.meta.url))).href;
const CANDIDATE_SUFFIXES = ['.ts', '.tsx', '/index.ts'];

export async function resolve(specifier, context, nextResolve) {
  const relative = specifier.startsWith('./') || specifier.startsWith('../');
  if (relative && context.parentURL?.startsWith(SRC_ROOT) && !/\.[cm]?[jt]sx?$/.test(specifier)) {
    for (const suffix of CANDIDATE_SUFFIXES) {
      const candidate = new URL(specifier + suffix, context.parentURL);
      if (existsSync(fileURLToPath(candidate))) {
        return { url: candidate.href, shortCircuit: true };
      }
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  // A component may import its own stylesheet, which Vite bundles. No test reads styles through
  // an import, so here it is an empty module.
  if (url.startsWith(SRC_ROOT) && url.endsWith('.css')) {
    return { format: 'module', source: '', shortCircuit: true };
  }
  if (!url.startsWith(SRC_ROOT) || !/\.tsx?$/.test(url)) return nextLoad(url, context);

  const source = await readFile(fileURLToPath(url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: fileURLToPath(url),
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      verbatimModuleSyntax: false,
      isolatedModules: true,
      sourceMap: false,
      inlineSourceMap: true,
    },
  });
  // import.meta is per module and extensible; Vite replaces import.meta.env at build time.
  const prelude = 'import.meta.env ??= globalThis.testViteEnv ?? {};';
  return { format: 'module', source: prelude + outputText, shortCircuit: true };
}

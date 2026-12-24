// Lint gate for the frontend (src/). The API is .NET (server/), checked by the C# compiler
// with warnings as errors and by CodeQL. CodeQL has no empty-block query for JavaScript or
// TypeScript, so `no-empty` with allowEmptyCatch: false closes that gap: an
// empty block, empty catch included, fails `npm run lint` unless it carries a
// comment giving the reason.
import tseslint from 'typescript-eslint';

//
// The browser E2E tests (e2e/, playwright.config.ts) get the same rules. There a missing
// `await` on a Playwright `expect` is a test that can never fail, so no-floating-promises
// matters as much as in src/.
const E2E_TS = ['e2e/**/*.ts', 'playwright.config.ts'];

export default tseslint.config(
  {
    // Playwright's outputs (traces, screenshots, the HTML report) are generated, not source.
    // .claude/worktrees holds other agents' checkouts of this repo, each with its own
    // node_modules: linting them crashed `npm run lint` and is not this checkout's code.
    ignores: [
      'dist/**',
      'node_modules/**',
      'server/**',
      'test-results/**',
      'playwright-report/**',
      '.claude/worktrees/**',
    ],
  },
  {
    files: ['src/**/*.{ts,tsx}', ...E2E_TS, 'e2e/**/*.mjs', 'test/support/**/*.ts'],
    languageOptions: {
      parser: tseslint.parser,
    },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: false }],
    },
  },
  // Type-aware rules (tsconfig.json covers src/). A promise that is neither awaited nor
  // handled turns a failure into a silent unhandled rejection, which is how failed saves
  // used to vanish from the UI.
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
  },
  // No god modules: a source file over 300 lines of code (blank lines and comments not counted)
  // fails lint, so a component or module that keeps growing is split along its
  // responsibilities instead. Tests (test/, e2e/) are not limited.
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'max-lines': ['error', { max: 300, skipBlankLines: true, skipComments: true }],
    },
  },
  // The same type-aware rules over the E2E TypeScript (e2e/tsconfig.json). playwright.config.ts
  // sits at the root, outside the root tsconfig.json (which is src/ only), so it is typed with
  // e2e/tsconfig.json too.
  {
    files: E2E_TS,
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ['playwright.config.ts'],
          defaultProject: 'e2e/tsconfig.json',
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
  }
);

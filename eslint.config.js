// Lint gate for the frontend (src/). The API is .NET (server/), checked by the C# compiler
// with warnings as errors and by CodeQL. CodeQL has no empty-block query for JavaScript or
// TypeScript, so `no-empty` with allowEmptyCatch: false closes that gap: an
// empty block, empty catch included, fails `npm run lint` unless it carries a
// comment giving the reason.
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    // .claude/worktrees holds other agents' checkouts of this repo, each with its own
    // node_modules: linting them crashed `npm run lint` and is not this checkout's code.
    ignores: ['dist/**', 'node_modules/**', 'server/**', '.claude/worktrees/**'],
  },
  {
    files: ['src/**/*.{ts,tsx}'],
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
  }
);

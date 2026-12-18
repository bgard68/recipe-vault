// Lint gate for every project in this repo: the frontend (src/) and the API
// (api/src/, api/test/). CodeQL has no empty-block query for JavaScript or
// TypeScript, so `no-empty` with allowEmptyCatch: false closes that gap: an
// empty block, empty catch included, fails `npm run lint` unless it carries a
// comment giving the reason.
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['dist/**', 'api/dist/**', 'node_modules/**', 'api/node_modules/**'],
  },
  {
    files: ['src/**/*.{ts,tsx}', 'api/src/**/*.ts', 'api/test/**/*.js'],
    languageOptions: {
      parser: tseslint.parser,
    },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: false }],
    },
  },
  // Type-aware rules for the TypeScript sources (each is covered by its own tsconfig:
  // tsconfig.json for src/, api/tsconfig.json for api/src/). A promise that is neither
  // awaited nor handled turns a failure into a silent unhandled rejection, which is how
  // failed saves used to vanish from the UI.
  {
    files: ['src/**/*.{ts,tsx}', 'api/src/**/*.ts'],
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

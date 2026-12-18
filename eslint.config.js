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
  }
);

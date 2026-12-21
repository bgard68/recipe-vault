// Registers the TypeScript loader for every test file: `node --import ./test/support/register.mjs
// --test`. See tsLoader.mjs for what it does and why.
import { register } from 'node:module';

register('./tsLoader.mjs', import.meta.url);

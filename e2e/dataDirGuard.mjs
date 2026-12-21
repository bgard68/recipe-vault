// start-api.mjs deletes its data folder recursively before every run, and the folder comes from an
// environment variable. The variable is untrusted (someone can run the script by hand with it set
// wrong), so the path is accepted only when it resolves to a folder named DATA_DIR_NAME directly
// inside the OS temp folder: nothing else can ever be deleted.
import path from 'node:path';

export const DATA_DIR_NAME = 'recipe-vault-e2e';

/**
 * Returns the resolved data folder, or throws when `value` is not `<tempRoot>/recipe-vault-e2e`.
 * @param {string | undefined} value the RECIPE_VAULT_E2E_DATA_DIR value
 * @param {string} tempRoot the OS temp folder (os.tmpdir())
 */
export function safeDataDir(value, tempRoot) {
  if (!value || !value.trim()) {
    throw new Error('RECIPE_VAULT_E2E_DATA_DIR is empty.');
  }
  const resolved = path.resolve(value);
  const expected = path.join(path.resolve(tempRoot), DATA_DIR_NAME);
  // Windows paths are case-insensitive, so compare them that way there.
  const same = process.platform === 'win32'
    ? resolved.toLowerCase() === expected.toLowerCase()
    : resolved === expected;
  if (!same) {
    throw new Error(`RECIPE_VAULT_E2E_DATA_DIR must be ${expected}, not ${resolved}.`);
  }
  return resolved;
}

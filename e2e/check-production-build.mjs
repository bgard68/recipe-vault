// Fails if anything of the E2E set-up reached the production build (dist/ after `npm run build`).
// Usage: node e2e/check-production-build.mjs [distDir]   (default: dist)
//
// The E2E run adds no code to the app: it uses the existing local preview sign-in and only
// configures the dev server (playwright.config.ts, vite.config.ts's proxy target). These markers
// are what would show if that ever changed, for example a test-only branch keyed on one of the
// E2E variables, or the E2E servers' addresses baked into the bundle. Any future E2E-only code
// must carry RECIPE_VAULT_E2E in its name so this check covers it.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const MARKERS = ['RECIPE_VAULT_E2E', 'RECIPE_VAULT_DEV_API_TARGET', '127.0.0.1:7181', '127.0.0.1:5183'];

const TEXT_EXTENSIONS = new Set(['.html', '.js', '.mjs', '.css', '.map', '.json', '.txt']);

function listFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full) : [full];
  });
}

/** Returns the problems found in the build at distDir; an empty list means it is clean. */
export function checkBuild(distDir) {
  let files;
  try {
    files = listFiles(distDir);
  } catch (err) {
    // readdirSync throws ENOENT when there is no build to check. That is a failure of the check,
    // not a pass: report it. Anything else is unexpected and rethrown.
    if (err?.code !== 'ENOENT') throw err;
    return [`${distDir} does not exist: run npm run build first`];
  }

  const textFiles = files.filter((f) => TEXT_EXTENSIONS.has(path.extname(f)));
  // A build with no JavaScript would pass vacuously; it is not the build this is meant to check.
  if (!textFiles.some((f) => f.endsWith('.js'))) {
    return [`${distDir} holds no JavaScript: not a Vite build`];
  }

  const problems = [];
  for (const file of textFiles) {
    const text = readFileSync(file, 'utf8');
    for (const marker of MARKERS) {
      if (text.includes(marker)) problems.push(`${path.relative(distDir, file)} contains "${marker}"`);
    }
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const distDir = path.resolve(process.argv[2] ?? 'dist');
  const problems = checkBuild(distDir);
  if (problems.length > 0) {
    console.error('The production build contains E2E test set-up:');
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log(`${distDir}: no E2E markers (${MARKERS.join(', ')}).`);
}

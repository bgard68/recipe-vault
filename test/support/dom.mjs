// A browser-like DOM for hook and component tests, from happy-dom. Import it FIRST in a test
// file, before React or Testing Library, so they see `window` and `document` when they load.
// Each test file runs in its own process under `node --test`, so the globals it installs stay
// inside the file that asked for them.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { after } from 'node:test';

GlobalRegistrator.register({ url: 'http://localhost/' });

// Every real API call gives its attempt an AbortSignal.timeout of up to 90 s that is never
// cleared (by design, see src/api/fetchWithRetry.ts). Under happy-dom that is a referenced
// happy-dom timer, so it held the test file's process open for up to 90 s after its last test.
// abort() cancels happy-dom's pending timers and requests once every test in the file is done.
after(() => window.happyDOM.abort());

// Tells React 19 that updates are wrapped in act(), as Testing Library does, so it does not
// warn that the test environment is not configured for act.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

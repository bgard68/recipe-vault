// A browser-like DOM for hook and component tests, from happy-dom. Import it FIRST in a test
// file, before React or Testing Library, so they see `window` and `document` when they load.
// Each test file runs in its own process under `node --test`, so the globals it installs stay
// inside the file that asked for them.
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });

// Tells React 19 that updates are wrapped in act(), as Testing Library does, so it does not
// warn that the test environment is not configured for act.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

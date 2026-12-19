import { broadcastResponseToMainFrame } from '@azure/msal-browser/redirect-bridge';

// Hands the sign-in response to the app window (see redirect.html). If that fails, the app
// window's own MSAL call times out and reports it, so logging here is only for whoever is
// looking at this pop-up's console.
broadcastResponseToMainFrame().catch((error: unknown) => {
  console.error('Could not hand the sign-in response to the app window:', error);
});

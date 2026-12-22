// Runs the test file with Microsoft Entra sign-in configured. Import it before anything from
// src/: the modules read these variables once, when they load. The values are made up, and no
// test reaches Microsoft (see fakeMsal.mjs).
export const API_SCOPE = 'api://recipe-vault-test/access';

globalThis.testViteEnv = {
  VITE_ENTRA_CLIENT_ID: '00000000-0000-0000-0000-000000000001',
  VITE_ENTRA_AUTHORITY: 'https://login.example.test/tenant',
  VITE_ENTRA_API_SCOPE: API_SCOPE,
};

// Where the E2E servers listen; shared by playwright.config.ts and the tests. Own ports (not the
// usual 5173/7071), so a run never reuses a developer's `npm run dev` or API, whose recipes the
// tests would otherwise reset.
export const API_PORT = 7181;
export const WEB_PORT = 5183;
export const API_URL = `http://127.0.0.1:${API_PORT}`;
export const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;

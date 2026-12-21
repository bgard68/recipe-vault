// The API's origin from Vite's VITE_API_BASE_URL, without a trailing slash; empty means the
// same origin as the page. One definition, read by every module that builds an API URL.
export const API_BASE_URL = ((import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() ?? '').replace(
  /\/+$/,
  ''
);

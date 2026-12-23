// The address of the person who runs the app. It is a setting of the API, never part of this build,
// and the API gives it to signed-in users.
import { isReportAddress } from '../utils/shareLink';
import { API_BASE_URL } from './apiBaseUrl';
import {
  authenticatedFetchJson,
  type AuthenticatedFetchDependencies,
  type AuthenticatedRequestOptions,
} from './authenticatedFetch';

/** The address, or null when the API has none to give. Throws when the answer is not usable. */
export async function getContactEmail(
  options: Pick<AuthenticatedRequestOptions, 'isSessionCurrent'>,
  deps: AuthenticatedFetchDependencies
): Promise<string | null> {
  const body = await authenticatedFetchJson<{ contactEmail?: unknown } | null>(
    `${API_BASE_URL}/api/auth/me`,
    { method: 'GET', cache: 'no-store' },
    options,
    deps
  );
  if (typeof body !== 'object' || body === null) throw new Error('The answer was not an account.');
  const address = body.contactEmail ?? null;
  if (address !== null && !isReportAddress(address)) throw new Error('The answer held no usable address.');
  return address;
}

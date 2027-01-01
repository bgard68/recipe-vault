// The calls only the site's owner may make: which of their recipes are public. The API decides who that is
// and answers anybody else 403; canPublish only says whether to show the screens.
import { DEMO_RECIPES } from '../data/demoRecipes';
import type {
  BuiltInChange,
  BuiltInLink,
  Publication,
  PublicationChoices,
  PublicationList,
  PublicationPlaces,
} from '../types/publicRecipe';
import { ApiError } from '../utils/errors';
import { isPhotoId } from '../utils/photoFormat';
import { LinkTakenError } from '../utils/publicationMessages';
import { isPublicRecipeId } from '../utils/publicRecipeId';
import { API_BASE_URL } from './apiBaseUrl';
import { authenticatedFetchBlob, authenticatedFetchJson, type AuthenticatedRequestOptions } from './authenticatedFetch';
import { getApiBearerToken } from './authEntra';

const API = { getToken: getApiBearerToken };

/**
 * `isSessionCurrent` (captureApiSession) ties several calls to the session the first was made in: a
 * "sync all" must not go on in the next person's.
 */
type OwnerOptions = Pick<AuthenticatedRequestOptions, 'isSessionCurrent' | 'signal'>;

const publicationUrl = (recipeId: string) => `${API_BASE_URL}/api/recipes/${encodeURIComponent(recipeId)}/publication`;

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** Throws for an unusable entry rather than leaving it out: the owner must not take it for not public. */
function toPublication(value: unknown): Publication {
  const raw = (value ?? {}) as Partial<Record<keyof Publication, unknown>>;
  const { recipeId, publicId, title, publishedAt } = raw;
  const photo = raw.photo ?? null;
  if (!isText(recipeId) || !isPublicRecipeId(publicId) || !isText(title) || !isText(publishedAt)) {
    throw new Error('The answer held no usable public recipe.');
  }
  if (photo !== null && !isPhotoId(photo)) throw new Error('The answer named no usable photo.');
  return {
    recipeId,
    publicId,
    title,
    inDemo: raw.inDemo === true,
    forNewAccounts: raw.forNewAccounts === true,
    includesNotes: raw.includesNotes === true,
    photo,
    publishedAt,
    changed: raw.changed === true,
    // Anything but a clear no counts as changed, so that nothing private is made public unseen.
    notesChanged: raw.notesChanged !== false,
    photoChanged: raw.photoChanged !== false,
    ...(raw.appPhoto === true && { appPhoto: true }),
  };
}

const BUILT_IN_IDS: ReadonlySet<unknown> = new Set(DEMO_RECIPES.map(({ id }) => id));

/** Throws for an unusable entry, as toPublication does: the owner must not take it for not linked. */
function toBuiltInLink(value: object): BuiltInLink {
  const raw = value as Partial<Record<keyof BuiltInLink, unknown>>;
  const { builtInId, hidden, keepBoth } = raw;
  const recipeId = raw.recipeId ?? null;
  const copiedPhoto = raw.copiedPhoto ?? null;
  if (
    !isText(builtInId) ||
    (recipeId !== null && !isText(recipeId)) ||
    (copiedPhoto !== null && !isPhotoId(copiedPhoto)) ||
    typeof hidden !== 'boolean' ||
    !Array.isArray(keepBoth) ||
    !keepBoth.every(isText)
  ) {
    throw new Error('The answer held no usable link.');
  }
  return { builtInId, recipeId, hidden, copiedPhoto, keepBoth };
}

/** Each link once. One for a recipe that this version of the app does not have says nothing to it. */
function toBuiltInLinks(value: unknown): BuiltInLink[] {
  if (!Array.isArray(value)) throw new Error('The answer was not a list of links.');
  const byId = new Map<string, BuiltInLink>();
  for (const entry of value as unknown[]) {
    if (typeof entry !== 'object' || entry === null) throw new Error('The answer held no usable link.');
    if (!BUILT_IN_IDS.has((entry as Partial<BuiltInLink>).builtInId)) continue;
    const link = toBuiltInLink(entry);
    if (byId.has(link.builtInId)) throw new Error('The answer held two links of one recipe.');
    byId.set(link.builtInId, link);
  }
  return [...byId.values()];
}

const limitOf = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

/** Whether the signed-in user may make recipes public. Throws when the answer is not an account. */
export async function loadCanPublish(options: OwnerOptions = {}): Promise<boolean> {
  const body = await authenticatedFetchJson<{ canPublish?: unknown } | null>(
    `${API_BASE_URL}/api/auth/me`,
    { method: 'GET', cache: 'no-store' },
    options,
    API
  );
  if (typeof body !== 'object' || body === null) throw new Error('The answer was not an account.');
  return body.canPublish === true;
}

/** Every recipe of the owner's that is public now, and how many can be. */
export async function listPublications(options: OwnerOptions = {}): Promise<PublicationList> {
  const body = await authenticatedFetchJson<Partial<Record<keyof PublicationList, unknown>> | null>(
    `${API_BASE_URL}/api/publications`,
    { method: 'GET', cache: 'no-store' },
    options,
    API
  );
  if (!Array.isArray(body?.publications) || typeof body.limit !== 'number') {
    throw new Error('The answer was not a list of public recipes.');
  }
  const publications = body.publications.map(toPublication);
  // An API from before the links. What the page needs of them is then not known.
  if (body.builtIns === undefined) return { publications, limit: body.limit };
  return {
    publications,
    limit: body.limit,
    newAccountsLimit: limitOf(body.newAccountsLimit),
    photosLimit: limitOf(body.photosLimit),
    builtIns: toBuiltInLinks(body.builtIns),
  };
}

/**
 * Changes several links in one write, all or none, and answers with every link there is then. Safe to
 * repeat. A LinkTakenError when one side has another link, and an ApiError with 404 when a recipe is not the
 * owner's.
 */
export async function saveBuiltIns(
  changes: readonly BuiltInChange[],
  options: OwnerOptions = {}
): Promise<BuiltInLink[]> {
  try {
    const body = await authenticatedFetchJson<{ builtIns?: unknown } | null>(
      `${API_BASE_URL}/api/publications/built-ins`,
      { method: 'PUT', body: JSON.stringify({ changes }) },
      options,
      API
    );
    return toBuiltInLinks(body?.builtIns);
  } catch (err) {
    // The same status means something else for savePublication, and the owner is told something else.
    if (err instanceof ApiError && err.status === 409) throw new LinkTakenError(err);
    throw err;
  }
}

/**
 * Makes the recipe public as it is stored now, or replaces what is public. Safe to repeat. An ApiError
 * says why not: 409 when `notes` or `photo` are not the recipe's any more, 422 for too many or too large.
 */
export async function savePublication(
  recipeId: string,
  choices: PublicationChoices,
  options: OwnerOptions = {}
): Promise<Publication> {
  const { inDemo, forNewAccounts, notes, photo, appPhoto } = choices;
  const body = JSON.stringify({ inDemo, forNewAccounts, notes, photo, ...(appPhoto && { appPhoto }) });
  return toPublication(
    await authenticatedFetchJson<unknown>(publicationUrl(recipeId), { method: 'PUT', body }, options, API)
  );
}

/**
 * Changes only where a public recipe is shown. What is public of it stays as it is, edited since or not. An
 * ApiError says why not: 404 when it is not public, 422 when new accounts get as many as they can.
 */
export async function savePublicationPlaces(
  recipeId: string,
  { inDemo, forNewAccounts }: PublicationPlaces,
  options: OwnerOptions = {}
): Promise<Publication> {
  const body = JSON.stringify({ inDemo, forNewAccounts });
  return toPublication(
    await authenticatedFetchJson<unknown>(`${publicationUrl(recipeId)}/places`, { method: 'PUT', body }, options, API)
  );
}

/** Takes the recipe off the public list. Also fine when it was not on it. */
export async function removePublication(recipeId: string, options: OwnerOptions = {}): Promise<void> {
  // Read as a file: the API answers 204 with no body, which is not JSON.
  const { body } = await authenticatedFetchBlob(publicationUrl(recipeId), { method: 'DELETE' }, options, API);
  if (body.size > 0) throw new Error('The answer did not confirm that the recipe is no longer public.');
}

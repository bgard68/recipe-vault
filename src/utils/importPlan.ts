// Turns a backup file into the import requests that carry it. The API reads only the first 100
// recipes of one import and refuses a body over 1 MiB, so a bigger backup is sent in chunks that
// fit both limits. Pure: nothing is sent from here (see useImportExport).
import type { RecipeInput } from '../types/recipe';
import { withoutHttpLinks } from './format';

/** The most recipes the API saves from one import (RecipeService.MaxImportCount). */
export const MAX_IMPORT_RECIPES = 100;

/** The largest import body the API reads (RecipeEndpoints.MaxImportBodyBytes). */
export const MAX_IMPORT_BODY_BYTES = 1024 * 1024;

/** One recipe of the backup. */
export interface ImportEntry {
  /** 0-based place in the file, to name the recipe to the user. */
  position: number;
  title: string;
  /** Untrusted: the file's own fields, minus http links. */
  recipe: RecipeInput;
  /** How many http links were left out of it. */
  droppedLinks: number;
}

/** What one import request carries. Never empty. */
export type ImportChunk = ImportEntry[];

export interface ImportPlan {
  chunks: ImportChunk[];
  /** Recipes that do not fit a request even alone. */
  tooLarge: ImportEntry[];
  /** Every recipe in the file that has a title: the ones in chunks and the ones too large. */
  total: number;
}

/** A backup file as it was read: only `recipes` is checked, and only for being a list. */
export interface BackupFile {
  recipes: unknown[];
  /** For readFilePhotos (backupPhotos.ts). */
  photos: unknown;
}

/**
 * A backup: a bare array of recipes, or { "recipes": [...], "photos": [...] }, where only the recipes
 * are needed. Null when the JSON is neither. Throws JSON.parse's SyntaxError when the text is not JSON.
 */
export function readBackupFile(text: string): BackupFile | null {
  const parsed = JSON.parse(text) as { recipes?: unknown; photos?: unknown } | unknown[] | null;
  if (Array.isArray(parsed)) return { recipes: parsed, photos: undefined };
  return Array.isArray(parsed?.recipes) ? { recipes: parsed.recipes, photos: parsed.photos } : null;
}

/** The recipes of a backup, as readBackupFile gives them. */
export const readBackup = (text: string): unknown[] | null => readBackupFile(text)?.recipes ?? null;

/** The entry's title, or null when it has none: the import skips such an entry. */
function titleOf(entry: unknown): string | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const title = (entry as { title?: unknown }).title;
  return typeof title === 'string' && title.trim() !== '' ? title.trim() : null;
}

/**
 * The backup's titled entries, ready to import. They are new recipes, and the API refuses an http
 * link on a new recipe: a backup exported before the https-only rule may hold some. Each is left
 * out, instead of the import failing.
 */
export function importEntries(backup: readonly unknown[]): ImportEntry[] {
  return backup.flatMap((entry, position) => {
    const title = titleOf(entry);
    if (title === null) return [];
    const { recipe, dropped } = withoutHttpLinks(entry);
    return [{ position, title, recipe: recipe as RecipeInput, droppedLinks: dropped }];
  });
}

const byteLength = (text: string) => new TextEncoder().encode(text).length;
// The body is {"recipes":[a,b,...]}: this much around the recipes, and a comma between two.
const ENVELOPE_BYTES = byteLength(JSON.stringify({ recipes: [] }));

/**
 * Splits entries, in file order, into chunks that each fit one import request. The same entries
 * always give the same chunks, so importing a file again repeats the same requests.
 */
export function planImport(entries: readonly ImportEntry[]): ImportPlan {
  const chunks: ImportChunk[] = [];
  const tooLarge: ImportEntry[] = [];
  let current: ImportChunk = [];
  let bytes = ENVELOPE_BYTES;

  for (const entry of entries) {
    const size = byteLength(JSON.stringify(entry.recipe));
    if (ENVELOPE_BYTES + size > MAX_IMPORT_BODY_BYTES) {
      tooLarge.push(entry);
      continue;
    }
    if (current.length === MAX_IMPORT_RECIPES || bytes + 1 + size > MAX_IMPORT_BODY_BYTES) {
      if (current.length > 0) chunks.push(current);
      current = [];
      bytes = ENVELOPE_BYTES;
    }
    bytes += size + (current.length > 0 ? 1 : 0);
    current.push(entry);
  }
  if (current.length > 0) chunks.push(current);
  return { chunks, tooLarge, total: entries.length };
}

/** The two halves of a chunk of at least two recipes, for one the API found too large to save. */
export function halve(chunk: ImportChunk): [ImportChunk, ImportChunk] {
  const middle = Math.ceil(chunk.length / 2);
  return [chunk.slice(0, middle), chunk.slice(middle)];
}

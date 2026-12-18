import { CosmosClient, type Container } from '@azure/cosmos';
import { DefaultAzureCredential } from '@azure/identity';
import { promises as fs } from 'fs';
import path from 'path';
import { SEED_RECIPES } from './seed';
import type { Recipe } from './types';

export type StorageBackend = 'cosmos' | 'local-file';

export interface RecipeStore {
  readonly backend: StorageBackend;
  listByUser(userId: string): Promise<Recipe[]>;
  getById(userId: string, id: string): Promise<Recipe | null>;
  upsert(recipe: Recipe): Promise<Recipe>;
  delete(userId: string, id: string): Promise<boolean>;
}

/**
 * Keyless Cosmos DB store using Microsoft Entra ID RBAC (`DefaultAzureCredential`).
 * Zero connection strings, keys, or passwords are ever read or stored.
 * In Azure: authenticates automatically via Managed Identity.
 * Locally: authenticates via `az login` developer identity (or uses LocalFileRecipeStore when COSMOS_ENDPOINT is unset).
 */
class CosmosRecipeStore implements RecipeStore {
  readonly backend: StorageBackend = 'cosmos';
  private containerPromise: Promise<Container> | null = null;

  constructor(
    private readonly endpoint: string,
    private readonly databaseId: string,
    private readonly containerId: string
  ) {}

  private getContainer(): Promise<Container> {
    if (!this.containerPromise) {
      const client = new CosmosClient({
        endpoint: this.endpoint,
        aadCredentials: new DefaultAzureCredential(),
      });

      this.containerPromise = (async () => {
        const database = client.database(this.databaseId);
        return database.container(this.containerId);
      })();
    }
    return this.containerPromise;
  }

  async listByUser(userId: string): Promise<Recipe[]> {
    const container = await this.getContainer();
    const { resources } = await container.items
      .query<Recipe>({
        query: 'SELECT * FROM c WHERE c.userId = @userId ORDER BY c.updatedAt DESC',
        parameters: [{ name: '@userId', value: userId }],
      })
      .fetchAll();
    return resources;
  }

  async getById(userId: string, id: string): Promise<Recipe | null> {
    const container = await this.getContainer();
    try {
      const { resource } = await container.item(id, userId).read<Recipe>();
      return resource ?? null;
    } catch (error: unknown) {
      const status = (error as { code?: number })?.code;
      if (status === 404) return null;
      throw error;
    }
  }

  async upsert(recipe: Recipe): Promise<Recipe> {
    const container = await this.getContainer();
    const { resource } = await container.items.upsert<Recipe>(recipe);
    return resource ?? recipe;
  }

  async delete(userId: string, id: string): Promise<boolean> {
    const container = await this.getContainer();
    try {
      await container.item(id, userId).delete();
      return true;
    } catch (error: unknown) {
      const status = (error as { code?: number })?.code;
      if (status === 404) return false;
      throw error;
    }
  }
}

class LocalFileRecipeStore implements RecipeStore {
  readonly backend: StorageBackend = 'local-file';
  private readonly filePath = path.join(process.cwd(), '.data', 'recipes.json');

  private async readAll(): Promise<Recipe[]> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as Recipe[]) : [];
    } catch (error: unknown) {
      // Only a missing file means "first run": seed it. Anything else (corrupt JSON, a
      // permission error) is rethrown, because seeding here would overwrite the developer's
      // existing local data.
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
      const seeded: Recipe[] = SEED_RECIPES.map((r) => ({ ...r, userId: 'local-dev-user' }));
      await this.writeAll(seeded);
      return seeded;
    }
  }

  private async writeAll(recipes: Recipe[]): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(recipes, null, 2), 'utf8');
  }

  async listByUser(userId: string): Promise<Recipe[]> {
    const all = await this.readAll();
    return all
      .filter((r) => r.userId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getById(userId: string, id: string): Promise<Recipe | null> {
    const all = await this.readAll();
    return all.find((r) => r.userId === userId && r.id === id) ?? null;
  }

  async upsert(recipe: Recipe): Promise<Recipe> {
    const all = await this.readAll();
    const index = all.findIndex((r) => r.userId === recipe.userId && r.id === recipe.id);
    if (index >= 0) {
      all[index] = recipe;
    } else {
      all.unshift(recipe);
    }
    await this.writeAll(all);
    return recipe;
  }

  async delete(userId: string, id: string): Promise<boolean> {
    const all = await this.readAll();
    const next = all.filter((r) => !(r.userId === userId && r.id === id));
    if (next.length === all.length) return false;
    await this.writeAll(next);
    return true;
  }
}

let cachedStore: RecipeStore | null = null;

export function getRecipeStore(): RecipeStore {
  if (cachedStore) return cachedStore;

  const endpoint = process.env.COSMOS_ENDPOINT?.trim();
  const databaseId = process.env.COSMOS_DATABASE_ID?.trim() || 'RecipeVaultDb';
  const containerId = process.env.COSMOS_CONTAINER_ID?.trim() || 'Recipes';

  if (endpoint) {
    cachedStore = new CosmosRecipeStore(endpoint, databaseId, containerId);
  } else {
    cachedStore = new LocalFileRecipeStore();
  }

  return cachedStore;
}

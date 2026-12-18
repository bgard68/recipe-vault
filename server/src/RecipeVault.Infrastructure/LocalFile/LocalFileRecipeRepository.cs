using System.Text.Json;
using RecipeVault.Application;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// Recipes in one JSON file, for local development without Cosmos DB. The first run (no file yet)
/// seeds the sample recipes for <see cref="LocalDevUser"/>. A file that exists but cannot be read
/// or parsed is an error, never re-seeded: seeding then would overwrite the developer's data.
/// Calls are serialized with a lock because each one is a whole-file read-modify-write.
/// </summary>
public sealed class LocalFileRecipeRepository(string filePath) : IRecipeRepository, IDisposable
{
    private readonly SemaphoreSlim _lock = new(1, 1);

    public string Backend => StorageBackends.LocalFile;

    public string FilePath { get; } = filePath;

    public Task<IReadOnlyList<Recipe>> ListByUserAsync(string userId, CancellationToken cancellationToken) =>
        LockedAsync<IReadOnlyList<Recipe>>(async ct =>
        {
            var all = await ReadAllAsync(ct);
            return all.Where(r => r.UserId == userId)
                .OrderByDescending(r => r.UpdatedAt, StringComparer.Ordinal)
                .ToList();
        }, cancellationToken);

    public Task<Recipe?> GetByIdAsync(string userId, string id, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var all = await ReadAllAsync(ct);
            return all.FirstOrDefault(r => r.UserId == userId && r.Id == id);
        }, cancellationToken);

    public Task<Recipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var all = await ReadAllAsync(ct);
            var index = all.FindIndex(r => r.UserId == recipe.UserId && r.Id == recipe.Id);
            if (index >= 0)
            {
                all[index] = recipe;
            }
            else
            {
                all.Insert(0, recipe);
            }

            await WriteAllAsync(all, ct);
            return recipe;
        }, cancellationToken);

    public Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken) =>
        LockedAsync(async ct =>
        {
            var all = await ReadAllAsync(ct);
            var removed = all.RemoveAll(r => r.UserId == userId && r.Id == id);
            if (removed == 0)
            {
                return false;
            }

            await WriteAllAsync(all, ct);
            return true;
        }, cancellationToken);

    public void Dispose() => _lock.Dispose();

    private async Task<T> LockedAsync<T>(Func<CancellationToken, Task<T>> action, CancellationToken cancellationToken)
    {
        await _lock.WaitAsync(cancellationToken);
        try
        {
            return await action(cancellationToken);
        }
        finally
        {
            _lock.Release();
        }
    }

    private async Task<List<Recipe>> ReadAllAsync(CancellationToken cancellationToken)
    {
        var stream = OpenIfExists();
        if (stream is null)
        {
            var seeded = SeedRecipes.ForUser(LocalDevUser.UserId);
            await WriteAllAsync(seeded, cancellationToken);
            return seeded;
        }

        await using (stream)
        {
            // JsonException for corrupt content propagates unchanged and the file is left as is.
            using var document = await JsonDocument.ParseAsync(stream, cancellationToken: cancellationToken);
            if (document.RootElement.ValueKind != JsonValueKind.Array)
            {
                throw new InvalidDataException(
                    $"The local recipe store '{FilePath}' does not hold a JSON array. Fix or delete the file.");
            }

            return document.RootElement.Deserialize<List<Recipe>>(RecipeJson.Options) ?? [];
        }
    }

    private FileStream? OpenIfExists()
    {
        try
        {
            return new FileStream(FilePath, FileMode.Open, FileAccess.Read, FileShare.Read, bufferSize: 4096, useAsync: true);
        }
        catch (IOException error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            // Only a missing file (or its missing folder) means "first run", which the caller
            // answers by seeding. Every other failure -- access denied, a locked file -- is not
            // caught here and propagates, because seeding would overwrite data that exists.
            return null;
        }
    }

    private async Task WriteAllAsync(List<Recipe> recipes, CancellationToken cancellationToken)
    {
        var directory = Path.GetDirectoryName(Path.GetFullPath(FilePath))!;
        Directory.CreateDirectory(directory);

        // Write to a temporary file and swap it in, so a crash mid-write cannot leave a truncated
        // store behind (which the next read would then refuse as corrupt).
        var temporary = FilePath + ".tmp";
        await using (var stream = new FileStream(temporary, FileMode.Create, FileAccess.Write, FileShare.None, bufferSize: 4096, useAsync: true))
        {
            await JsonSerializer.SerializeAsync(stream, recipes, RecipeJson.Indented, cancellationToken);
        }

        File.Move(temporary, FilePath, overwrite: true);
    }
}

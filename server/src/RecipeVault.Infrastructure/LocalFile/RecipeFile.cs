using System.Text.Json;
using RecipeVault.Application;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// The local store's JSON file: whole-file reads and crash-safe whole-file writes. The first read
/// (no file yet) seeds the sample recipes for <see cref="LocalDevUser"/>. Not thread-safe on its
/// own: <see cref="LocalFileRecipeRepository"/> serializes every read-modify-write.
/// </summary>
internal sealed class RecipeFile(string filePath)
{
    public string FilePath { get; } = filePath;

    public async Task<List<Recipe>> ReadAllAsync(CancellationToken cancellationToken)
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

    public async Task WriteAllAsync(List<Recipe> recipes, CancellationToken cancellationToken)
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
}

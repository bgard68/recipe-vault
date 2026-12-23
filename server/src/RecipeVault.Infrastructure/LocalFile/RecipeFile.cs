using System.Text.Json;
using RecipeVault.Application;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.Samples;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// The local store's JSON file: whole-file reads and crash-safe whole-file writes. The first read
/// (no file yet) seeds the sample recipes for <see cref="LocalDevUser"/>. Not thread-safe on its
/// own: <see cref="LocalFileRecipeRepository"/> serializes every read-modify-write.
/// </summary>
internal sealed class RecipeFile(string filePath)
{
    private static readonly SampleRecipeCatalog Samples = new();

    public string FilePath { get; } = filePath;

    public async Task<List<StoredDocument<Recipe>>> ReadAllAsync(CancellationToken cancellationToken)
    {
        var stream = JsonFile.OpenIfExists(FilePath);
        if (stream is null)
        {
            var seeded = Samples.ForUser(LocalDevUser.UserId).Select(r => new StoredDocument<Recipe>(r)).ToList();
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

            return document.RootElement.Deserialize<List<StoredDocument<Recipe>>>(RecipeJson.Options) ?? [];
        }
    }

    public Task WriteAllAsync(List<StoredDocument<Recipe>> recipes, CancellationToken cancellationToken) =>
        JsonFile.WriteAtomicAsync(FilePath, recipes, RecipeJson.Indented, cancellationToken);
}

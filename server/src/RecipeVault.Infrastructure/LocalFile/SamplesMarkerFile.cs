using System.Text.Json;

namespace RecipeVault.Infrastructure.LocalFile;

/// <summary>
/// The local store's "samples added" markers: a sidecar JSON array of user ids next to the recipe
/// file (<c>&lt;store&gt;.samples.json</c>). Kept apart so the recipe file stays a plain array of
/// recipes. A missing sidecar means no user has a marker yet; one that cannot be parsed is an
/// error, never reset, because resetting would bring back samples users deleted. Not thread-safe
/// on its own: <see cref="LocalFileRecipeRepository"/> reads and writes it inside its lock.
/// </summary>
internal sealed class SamplesMarkerFile(string recipeFilePath)
{
    public string FilePath { get; } = recipeFilePath + ".samples.json";

    public async Task<HashSet<string>> ReadAsync(CancellationToken cancellationToken)
    {
        var stream = JsonFile.OpenIfExists(FilePath);
        if (stream is null)
        {
            return new HashSet<string>(StringComparer.Ordinal);
        }

        await using (stream)
        {
            // JsonException for corrupt content propagates unchanged and the file is left as is.
            var userIds = await JsonSerializer.DeserializeAsync<List<string>>(stream, RecipeJson.Options, cancellationToken)
                ?? throw new InvalidDataException(
                    $"The local samples marker file '{FilePath}' does not hold a JSON array. Fix or delete the file.");
            return new HashSet<string>(userIds, StringComparer.Ordinal);
        }
    }

    public Task WriteAsync(HashSet<string> userIds, CancellationToken cancellationToken) =>
        JsonFile.WriteAtomicAsync(FilePath, userIds.Order(StringComparer.Ordinal).ToList(), RecipeJson.Indented, cancellationToken);
}

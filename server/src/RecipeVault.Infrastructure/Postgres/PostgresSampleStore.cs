using System.Text.Json;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// The sample recipes in PostgreSQL: added once per account, and restored when the user asks. Both write the
/// user's "samples added" marker (<see cref="SamplesMarker"/>) first and in the same transaction, so of two
/// requests at once the second waits for the first and then sees what it did.
/// </summary>
internal sealed class PostgresSampleStore(PostgresDatabase database, TimeProvider clock)
{
    /// <summary>
    /// Asks for the samples only when the marker is missing, and outside the transaction, because that can
    /// be a call to the database of its own.
    /// </summary>
    public async Task<bool> SeedOnceAsync(
        string userId, Func<CancellationToken, Task<IReadOnlyList<Recipe>>> loadSamples, CancellationToken cancellationToken)
    {
        if (await database.ReadAsync(userId, (documents, token) => documents.FindAsync(SamplesMarker.MarkerId, token), cancellationToken) is not null)
        {
            return false;
        }

        var samples = StoredPostgresRecipe.NewOf(userId, await loadSamples(cancellationToken));
        var marker = Marker(userId);
        return await database.WriteAsync(
            userId,
            async (documents, token) =>
            {
                if (!await documents.InsertAsync(marker, token))
                {
                    return false;
                }

                // Never over a recipe the user already has under a sample's id.
                await documents.InsertMissingAsync(samples, token);
                return true;
            },
            cancellationToken);
    }

    public async Task<IReadOnlyList<VersionedRecipe>> RestoreAsync(
        string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken)
    {
        var restored = StoredPostgresRecipe.NewOf(userId, samples);
        var marker = Marker(userId);
        await database.WriteAsync(
            userId,
            async (documents, token) =>
            {
                await documents.UpsertAsync([marker], token);
                await documents.UpsertAsync(restored, token);
                return true;
            },
            cancellationToken);
        return PostgresRecipeRepository.WithVersions(samples, restored);
    }

    private DocumentWrite Marker(string userId) => new(
        SamplesMarker.MarkerId,
        SamplesMarker.MarkerDocType,
        JsonSerializer.Serialize(SamplesMarker.For(userId, IsoTimestamp.Format(clock.GetUtcNow())), RecipeJson.Options));
}

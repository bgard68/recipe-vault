using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Recipes in PostgreSQL, each a document in its owner's partition. The owner's other documents there have
/// another kind and a reserved id (<see cref="ReservedIds"/>), so no recipe operation can reach one. The
/// samples are <see cref="PostgresSampleStore"/>'s job.
/// </summary>
internal sealed class PostgresRecipeRepository(PostgresDatabase database, TimeProvider clock) : IRecipeRepository
{
    private readonly PostgresSampleStore _samples = new(database, clock);

    public string Backend => StorageBackends.Postgres;

    public Task<IReadOnlyList<VersionedRecipe>> ListVersionedByUserAsync(string userId, CancellationToken cancellationToken) =>
        database.ReadLongAsync<IReadOnlyList<VersionedRecipe>>(
            userId,
            async (documents, token) =>
                await documents.ListAsync(DocumentTypes.Recipe, token).Select(StoredPostgresRecipe.Read).ToListAsync(token),
            cancellationToken);

    public Task<int> CountByUserAsync(string userId, CancellationToken cancellationToken) =>
        database.ReadAsync(userId, (documents, token) => documents.CountAsync(DocumentTypes.Recipe, token), cancellationToken);

    /// <summary>
    /// Added up by the database, which knows how long each text is, so nothing of it is sent here. The stored
    /// text is the JSON that <see cref="RecipeStorageLimit.StoredSizeOf"/> measures, unknown fields and all.
    /// </summary>
    public Task<bool> HoldsMoreThanAsync(string userId, long bytes, IReadOnlySet<string> exceptIds, CancellationToken cancellationToken) =>
        database.ReadAsync(
            userId,
            async (documents, token) => await documents.BodyBytesAsync(DocumentTypes.Recipe, exceptIds, token) > bytes,
            cancellationToken);

    public async Task<VersionedRecipe?> GetForUpdateAsync(string userId, string id, CancellationToken cancellationToken)
    {
        if (ReservedIds.IsReserved(id))
        {
            return null;
        }

        var row = await database.ReadAsync(userId, (documents, token) => documents.FindAsync(id, token), cancellationToken);
        return row is null ? null : StoredPostgresRecipe.ReadWhole(row);
    }

    public async Task<string?> GetVersionAsync(string userId, string id, CancellationToken cancellationToken) =>
        ReservedIds.IsReserved(id)
            ? null
            : await database.ReadAsync(userId, (documents, token) => documents.VersionAsync(id, token), cancellationToken);

    public async Task<VersionedRecipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken)
    {
        // Recipe ids are made by the server, so this cannot happen through the API; it guards the app's
        // other documents against a future caller that passes an id through.
        if (ReservedIds.IsReserved(recipe.Id))
        {
            throw new ArgumentException("That recipe id is reserved.", nameof(recipe));
        }

        var document = StoredPostgresRecipe.New(recipe);
        await database.WriteAsync(
            recipe.UserId,
            async (documents, token) =>
            {
                await documents.UpsertAsync([document], token);
                return true;
            },
            cancellationToken);
        return new VersionedRecipe(recipe, document.Version);
    }

    public Task<ReplaceOutcome> ReplaceAsync(Recipe recipe, string version, CancellationToken cancellationToken) =>
        database.WriteAsync(
            recipe.UserId, (documents, token) => StoredPostgresRecipe.ReplaceAsync(documents, recipe, version, token), cancellationToken);

    public async Task<IReadOnlyList<VersionedRecipe>> AddRangeAsync(
        string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken) =>
        await AddRangeIfAbsentAsync(userId, recipes, cancellationToken)
        ?? throw new InvalidOperationException($"An id of the {recipes.Count} new recipes is already taken; nothing was saved.");

    public async Task<IReadOnlyList<VersionedRecipe>?> AddRangeIfAbsentAsync(
        string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken)
    {
        if (recipes.Count == 0)
        {
            return [];
        }

        var added = StoredPostgresRecipe.NewOf(userId, recipes);
        if (added.DistinctBy(document => document.Id, StringComparer.Ordinal).Count() < added.Count)
        {
            return null;
        }

        var saved = await database.WriteAsync(
            userId,
            async (documents, token) =>
            {
                var all = await documents.InsertMissingAsync(added, token) == added.Count;
                if (!all)
                {
                    documents.Abandon();
                }

                return all;
            },
            cancellationToken);
        return saved ? WithVersions(recipes, added) : null;
    }

    public async Task<IReadOnlyList<VersionedRecipe>> GetManyAsync(
        string userId, IReadOnlyList<string> ids, CancellationToken cancellationToken)
    {
        var wanted = ids.Where(id => !ReservedIds.IsReserved(id)).Distinct(StringComparer.Ordinal).ToList();
        if (wanted.Count == 0)
        {
            return [];
        }

        var rows = await database.ReadLongAsync(
            userId, (documents, token) => documents.FindManyAsync(DocumentTypes.Recipe, wanted, token), cancellationToken);
        var found = rows.ToDictionary(row => row.Id, StringComparer.Ordinal);
        return wanted.Where(found.ContainsKey).Select(id => StoredPostgresRecipe.Read(found[id])).ToList();
    }

    public async Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken) =>
        await DeleteAsync(userId, id, version: null, cancellationToken) == DeleteStatus.Deleted;

    public Task<DeleteStatus> DeleteIfMatchAsync(string userId, string id, string version, CancellationToken cancellationToken) =>
        DeleteAsync(userId, id, version, cancellationToken);

    public Task<bool> SeedSamplesOnceAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken) =>
        _samples.SeedOnceAsync(userId, _ => Task.FromResult(samples), cancellationToken);

    public Task<bool> SeedSamplesOnceAsync(
        string userId, Func<CancellationToken, Task<IReadOnlyList<Recipe>>> loadSamples, CancellationToken cancellationToken) =>
        _samples.SeedOnceAsync(userId, loadSamples, cancellationToken);

    public Task<IReadOnlyList<VersionedRecipe>> RestoreSamplesAsync(
        string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken) =>
        _samples.RestoreAsync(userId, samples, cancellationToken);

    internal static IReadOnlyList<VersionedRecipe> WithVersions(IReadOnlyList<Recipe> recipes, IReadOnlyList<DocumentWrite> documents) =>
        [.. recipes.Zip(documents, (recipe, document) => new VersionedRecipe(recipe, document.Version))];

    /// <summary>
    /// The recipe and its picture, both or neither. The recipe is locked first, so a picture that is being
    /// saved with it is either deleted here too, or refused because its recipe is gone. The recipe itself is
    /// not read, so a damaged one can be deleted.
    /// </summary>
    private Task<DeleteStatus> DeleteAsync(string userId, string id, string? version, CancellationToken cancellationToken) =>
        ReservedIds.IsReserved(id)
            ? Task.FromResult(DeleteStatus.NotFound)
            : database.WriteAsync(
                userId,
                async (documents, token) =>
                {
                    var stored = await documents.LockVersionAsync(id, token);
                    if (stored is null)
                    {
                        return DeleteStatus.NotFound;
                    }

                    if (version is not null && !string.Equals(stored, version, StringComparison.Ordinal))
                    {
                        return DeleteStatus.Conflict;
                    }

                    await documents.DeleteAsync(id, token);
                    await documents.DeleteAsync(RecipePhotoIds.RecordId(id), token);
                    return DeleteStatus.Deleted;
                },
                cancellationToken);
}

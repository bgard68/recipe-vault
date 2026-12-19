using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// The recipe use cases. Every operation takes the signed-in user's id and touches only that
/// user's recipes. Each account starts with copies of the sample recipes (added on its first
/// list); the originals in <see cref="ISampleRecipeSource"/> are never changed, so a user can
/// restore them at any time.
/// </summary>
public sealed class RecipeService(IRecipeRepository repository, ISampleRecipeSource samples, TimeProvider clock)
{
    /// <summary>Entries past this many in one import are ignored, as in the original API.</summary>
    public const int MaxImportCount = 100;

    /// <summary>How many times an update is tried when other requests keep changing the recipe.</summary>
    public const int MaxUpdateAttempts = 3;

    public const string ConcurrentUpdateMessage =
        "This recipe was changed at the same time by another request. Reload and try again.";

    private static readonly Func<string> NewId = static () => Guid.NewGuid().ToString();

    public string StorageBackend => repository.Backend;

    public async Task<IReadOnlyList<Recipe>> ListAsync(string userId, RecipeQuery query, CancellationToken cancellationToken)
    {
        // The list is the first thing a new account's client asks for, so the samples are added
        // here. The store's marker makes it once per account: deleting every sample does not
        // bring them back on the next list (restoring them is an explicit request).
        await repository.SeedSamplesOnceAsync(userId, StampedSamples(userId), cancellationToken);
        var recipes = await repository.ListByUserAsync(userId, cancellationToken);
        return query.Apply(recipes);
    }

    /// <summary>
    /// Brings the original samples back and returns the ones that were written.
    /// <see cref="SampleRestoreMode.Missing"/> re-adds only samples whose id the user no longer
    /// has; <see cref="SampleRestoreMode.Reset"/> writes every sample, overwriting the user's
    /// edits to them. Recipes that are not samples are never touched.
    /// </summary>
    public async Task<IReadOnlyList<Recipe>> RestoreSamplesAsync(
        string userId,
        SampleRestoreMode mode,
        CancellationToken cancellationToken)
    {
        IReadOnlyList<Recipe> toRestore = StampedSamples(userId);
        if (mode == SampleRestoreMode.Missing)
        {
            var current = await repository.ListByUserAsync(userId, cancellationToken);
            var have = current.Select(r => r.Id).ToHashSet(StringComparer.Ordinal);
            toRestore = toRestore.Where(r => !have.Contains(r.Id)).ToList();
        }

        await repository.RestoreSamplesAsync(userId, toRestore, cancellationToken);
        return toRestore;
    }

    /// <summary>The user's copies of the samples, dated now so they read as new in the list.</summary>
    private List<Recipe> StampedSamples(string userId)
    {
        var now = IsoTimestamp.Format(clock.GetUtcNow());
        return samples.ForUser(userId).Select(r => r with { CreatedAt = now, UpdatedAt = now }).ToList();
    }

    public Task<Recipe?> GetAsync(string userId, string id, CancellationToken cancellationToken) =>
        repository.GetByIdAsync(userId, id, cancellationToken);

    public async Task<RecipeResult<Recipe>> CreateAsync(string userId, RecipeInput input, CancellationToken cancellationToken)
    {
        // Checked before anything else, so a create without a title says so even when other
        // fields are also wrong.
        if (string.IsNullOrWhiteSpace(input.Title))
        {
            return RecipeResult<Recipe>.Invalid(RecipeRules.TitleRequiredMessage);
        }

        var built = RecipeBuilder.Build(input, userId, existing: null, NewId, clock.GetUtcNow());
        if (!built.IsValid)
        {
            return RecipeResult<Recipe>.Invalid(built.Error);
        }

        return RecipeResult<Recipe>.Ok(await repository.UpsertAsync(built.Recipe, cancellationToken));
    }

    public async Task<RecipeResult<Recipe>> UpdateAsync(
        string userId,
        string id,
        RecipeInput input,
        CancellationToken cancellationToken)
    {
        // Optimistic concurrency: replace only the version that was read. An update changes only
        // the fields that were sent, so after a conflict the same input is re-applied to the
        // fresh recipe. A recipe deleted meanwhile stays deleted (NotFound), never re-created.
        for (var attempt = 0; attempt < MaxUpdateAttempts; attempt++)
        {
            var current = await repository.GetForUpdateAsync(userId, id, cancellationToken);
            if (current is null)
            {
                return RecipeResult<Recipe>.NotFound();
            }

            var built = RecipeBuilder.Build(input, userId, current.Recipe, NewId, clock.GetUtcNow());
            if (!built.IsValid)
            {
                return RecipeResult<Recipe>.Invalid(built.Error);
            }

            var outcome = await repository.ReplaceAsync(built.Recipe, current.Version, cancellationToken);
            switch (outcome.Status)
            {
                case ReplaceStatus.Replaced:
                    return RecipeResult<Recipe>.Ok(outcome.Recipe!);
                case ReplaceStatus.NotFound:
                    return RecipeResult<Recipe>.NotFound();
            }
        }

        return RecipeResult<Recipe>.Conflict(ConcurrentUpdateMessage);
    }

    public Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken) =>
        repository.DeleteAsync(userId, id, cancellationToken);

    /// <summary>
    /// Imports up to <see cref="MaxImportCount"/> recipes. Entries that are not objects or have no
    /// title are skipped. Every entry is validated before any is saved, so one bad entry cannot
    /// leave a half-done import behind; the error names the entry (1-based) so the user can fix
    /// the file.
    /// </summary>
    public async Task<RecipeResult<IReadOnlyList<Recipe>>> ImportAsync(
        string userId,
        IReadOnlyList<RecipeInput?> inputs,
        CancellationToken cancellationToken)
    {
        var now = clock.GetUtcNow();
        var toSave = new List<Recipe>();
        foreach (var (input, index) in inputs.Take(MaxImportCount).Select((input, index) => (input, index)))
        {
            if (input is null || string.IsNullOrWhiteSpace(input.Title))
            {
                continue;
            }

            var built = RecipeBuilder.Build(input, userId, existing: null, NewId, now);
            if (!built.IsValid)
            {
                return RecipeResult<IReadOnlyList<Recipe>>.Invalid($"Recipe {index + 1}: {built.Error}");
            }

            toSave.Add(built.Recipe);
        }

        // One atomic save: a disconnect or store failure cannot leave half an import behind.
        IReadOnlyList<Recipe> imported = toSave.Count == 0 ? toSave : await repository.AddRangeAsync(userId, toSave, cancellationToken);
        return RecipeResult<IReadOnlyList<Recipe>>.Ok(imported);
    }
}

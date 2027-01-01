using RecipeVault.Application.Publishing;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// The recipe use cases. Every operation takes the signed-in user's id and touches only that
/// user's recipes. Each account starts with copies of the sample recipes (added on its first
/// list); the originals in <see cref="ISampleRecipeSource"/> are never changed, so a user can
/// restore them at any time. With publishing (<paramref name="publicSamples"/>) the samples include the
/// public recipes meant for accounts.
/// </summary>
public sealed class RecipeService(
    IRecipeRepository repository, ISampleRecipeSource samples, TimeProvider clock, PublicSamples? publicSamples = null)
{
    /// <summary>Entries past this many in one import are ignored, as in the original API.</summary>
    public const int MaxImportCount = 100;

    /// <summary>
    /// Most recipes one user can keep. A create, import or samples restore that would go past it
    /// is refused whole (<see cref="RecipeResultStatus.LimitReached"/>); see <see cref="RecipeLimit"/>,
    /// including why it is a soft cap under concurrent requests.
    /// </summary>
    public const int MaxRecipesPerUser = 1000;

    /// <summary>How many times an update is tried when other requests keep changing the recipe.</summary>
    public const int MaxUpdateAttempts = 3;

    public const string ConcurrentUpdateMessage =
        "This recipe was changed at the same time by another request. Reload and try again.";

    public const string PreconditionFailedMessage =
        "This recipe was changed since you loaded it. Reload it and try again.";

    private static readonly Func<string> NewId = static () => Guid.NewGuid().ToString();

    public string StorageBackend => repository.Backend;

    /// <summary>The user's recipes that match <paramref name="query"/>, each with its current version.</summary>
    public async Task<IReadOnlyList<VersionedRecipe>> ListAsync(string userId, RecipeQuery query, CancellationToken cancellationToken)
    {
        // The list is the first thing a new account's client asks for, so the samples are added
        // here. The store's marker makes it once per account: deleting every sample does not
        // bring them back on the next list (restoring them is an explicit request).
        await repository.SeedSamplesOnceAsync(userId, ct => StampedSamplesAsync(userId, ct), cancellationToken);
        var recipes = await repository.ListVersionedByUserAsync(userId, cancellationToken);
        return query.Apply(recipes);
    }

    /// <summary>
    /// Brings the original samples back and returns the ones that were written, with their
    /// versions. <see cref="SampleRestoreMode.Missing"/> re-adds only samples whose id the user no
    /// longer has; <see cref="SampleRestoreMode.Reset"/> writes every sample, overwriting the
    /// user's edits to them. Recipes that are not samples are never touched. Refused whole
    /// (<see cref="RecipeResultStatus.LimitReached"/>) when the samples it would write would take the
    /// user past <see cref="MaxRecipesPerUser"/> or <see cref="RecipeStorageLimit.MaxBytesPerUser"/>.
    /// </summary>
    public async Task<RecipeResult<IReadOnlyList<Recipe>>> RestoreSamplesAsync(
        string userId,
        SampleRestoreMode mode,
        CancellationToken cancellationToken)
    {
        var toRestore = await StampedSamplesAsync(userId, cancellationToken);

        // Which samples the user still has: one read of the sample ids, not of every recipe.
        var current = await repository.GetManyAsync(userId, toRestore.Select(r => r.Id).ToList(), cancellationToken);
        var have = current.Select(r => r.Recipe.Id).ToHashSet(StringComparer.Ordinal);
        if (mode == SampleRestoreMode.Missing)
        {
            toRestore = toRestore.Where(r => !have.Contains(r.Id)).ToList();
        }

        var adding = toRestore.Count(r => !have.Contains(r.Id));
        if (await RecipeLimit.RefusalAsync(repository, userId, toRestore, adding, cancellationToken) is { } refusal)
        {
            return RecipeResult<IReadOnlyList<Recipe>>.LimitReached(refusal);
        }

        var restored = await repository.RestoreSamplesAsync(userId, toRestore, cancellationToken);
        return RecipeResult<IReadOnlyList<Recipe>>.Ok(restored.Recipes(), restored.VersionsById());
    }

    /// <summary>The user's copies of the samples, dated now so they read as new in the list.</summary>
    private Task<IReadOnlyList<Recipe>> StampedSamplesAsync(string userId, CancellationToken cancellationToken) =>
        samples.StampedWithPublicAsync(publicSamples, userId, clock, cancellationToken);

    /// <summary>The recipe with its current version (the HTTP ETag); null when the user has none with that id.</summary>
    public Task<VersionedRecipe?> GetVersionedAsync(string userId, string id, CancellationToken cancellationToken) =>
        repository.GetForUpdateAsync(userId, id, cancellationToken);

    public async Task<RecipeResult<Recipe>> CreateAsync(string userId, RecipeInput input, CancellationToken cancellationToken) =>
        await AddAsync(
            userId,
            RecipeAddition.Create(input),
            async (recipes, ct) => [await repository.UpsertAsync(recipes[0], ct)],
            cancellationToken);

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

            var edited = await EditAsync(current, input, cancellationToken);
            if (edited.Status != RecipeResultStatus.Ok)
            {
                return edited;
            }

            var outcome = await repository.ReplaceAsync(edited.Value!, current.Version, cancellationToken);
            switch (outcome.Status)
            {
                case ReplaceStatus.Replaced:
                    return RecipeResult<Recipe>.Ok(outcome.Recipe!, outcome.Version!);
                case ReplaceStatus.NotFound:
                    return RecipeResult<Recipe>.NotFound();
            }
        }

        return RecipeResult<Recipe>.Conflict(ConcurrentUpdateMessage);
    }

    /// <summary>
    /// An update conditional on the caller's version (an HTTP <c>If-Match</c>, compared strongly:
    /// ordinal, so a weak tag never matches). When the stored recipe is not at
    /// <paramref name="expectedVersion"/> the result is <see cref="RecipeResultStatus.PreconditionFailed"/>
    /// with the current version, and nothing is written. Unlike <see cref="UpdateAsync(string, string, RecipeInput, CancellationToken)"/>
    /// this never retries: the caller asked for exactly that version, so a concurrent change is
    /// theirs to see and merge, not ours to overwrite. The precondition is checked before the
    /// input is validated, as RFC 9110 orders them; a missing recipe is still 404.
    /// </summary>
    public async Task<RecipeResult<Recipe>> UpdateIfMatchAsync(
        string userId,
        string id,
        RecipeInput input,
        string expectedVersion,
        CancellationToken cancellationToken)
    {
        var current = await repository.GetForUpdateAsync(userId, id, cancellationToken);
        if (current is null)
        {
            return RecipeResult<Recipe>.NotFound();
        }

        if (!string.Equals(current.Version, expectedVersion, StringComparison.Ordinal))
        {
            return RecipeResult<Recipe>.PreconditionFailed(current.Version, PreconditionFailedMessage);
        }

        var edited = await EditAsync(current, input, cancellationToken);
        if (edited.Status != RecipeResultStatus.Ok)
        {
            return edited;
        }

        // One conditional write with the caller's version; a change that landed between the read
        // and this write makes the store refuse it.
        var outcome = await repository.ReplaceAsync(edited.Value!, expectedVersion, cancellationToken);
        return outcome.Status switch
        {
            ReplaceStatus.Replaced => RecipeResult<Recipe>.Ok(outcome.Recipe!, outcome.Version!),
            ReplaceStatus.NotFound => RecipeResult<Recipe>.NotFound(),
            _ => await PreconditionFailedAsync<Recipe>(userId, id, cancellationToken),
        };
    }

    /// <summary>
    /// The recipe an update would write, not yet written: <paramref name="current"/> with the sent
    /// fields applied. Or the refusal: input that is not valid, or growth past
    /// <see cref="RecipeStorageLimit.MaxBytesPerUser"/>.
    /// </summary>
    private async Task<RecipeResult<Recipe>> EditAsync(VersionedRecipe current, RecipeInput input, CancellationToken cancellationToken)
    {
        var built = RecipeBuilder.Build(input, current.Recipe.UserId, current.Recipe, NewId, clock.GetUtcNow());
        if (!built.IsValid)
        {
            return RecipeResult<Recipe>.Invalid(built.Error);
        }

        return await RecipeStorageLimit.WouldGrowPastAsync(repository, current, built.Recipe, cancellationToken)
            ? RecipeResult<Recipe>.LimitReached(RecipeStorageLimit.LimitReachedMessage)
            : RecipeResult<Recipe>.Ok(built.Recipe);
    }

    public Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken) =>
        repository.DeleteAsync(userId, id, cancellationToken);

    /// <summary>
    /// A delete conditional on the caller's version (an HTTP <c>If-Match</c>, compared strongly),
    /// as one conditional write and no retry. <see cref="RecipeResultStatus.PreconditionFailed"/>
    /// carries the current version; a missing recipe is <see cref="RecipeResultStatus.NotFound"/>.
    /// </summary>
    public async Task<RecipeResult<bool>> DeleteIfMatchAsync(
        string userId,
        string id,
        string expectedVersion,
        CancellationToken cancellationToken)
    {
        // Read first, so a version the store could never hold (a weak tag) is refused here and
        // never sent to the store, and a refusal can name the current version. Only the version: a
        // refused delete costs its caller nothing, so it must not read a large recipe each time.
        var current = await repository.GetVersionAsync(userId, id, cancellationToken);
        if (current is null)
        {
            return RecipeResult<bool>.NotFound();
        }

        if (!string.Equals(current, expectedVersion, StringComparison.Ordinal))
        {
            return RecipeResult<bool>.PreconditionFailed(current, PreconditionFailedMessage);
        }

        return await repository.DeleteIfMatchAsync(userId, id, expectedVersion, cancellationToken) switch
        {
            DeleteStatus.Deleted => RecipeResult<bool>.Ok(true),
            DeleteStatus.NotFound => RecipeResult<bool>.NotFound(),
            _ => await PreconditionFailedAsync<bool>(userId, id, cancellationToken),
        };
    }

    /// <summary>
    /// The store refused a conditional write: the recipe changed after it was read. Reads it once
    /// more (a read, not a retry of the write) for the version to report; gone meanwhile is 404.
    /// </summary>
    private async Task<RecipeResult<T>> PreconditionFailedAsync<T>(string userId, string id, CancellationToken cancellationToken)
    {
        var latest = await repository.GetVersionAsync(userId, id, cancellationToken);
        return latest is null
            ? RecipeResult<T>.NotFound()
            : RecipeResult<T>.PreconditionFailed(latest, PreconditionFailedMessage);
    }

    /// <summary>
    /// Imports up to <see cref="MaxImportCount"/> recipes. Entries that are not objects or have no
    /// title are skipped. Every entry is validated before any is saved, so one bad entry cannot
    /// leave a half-done import behind; the error names the entry (1-based) so the user can fix
    /// the file.
    /// </summary>
    public async Task<RecipeResult<IReadOnlyList<Recipe>>> ImportAsync(
        string userId,
        IReadOnlyList<RecipeInput?> inputs,
        CancellationToken cancellationToken) =>
        await AddAsync(
            userId,
            RecipeAddition.Import(inputs),
            // One atomic save: a disconnect or store failure cannot leave half an import behind.
            (recipes, ct) => repository.AddRangeAsync(userId, recipes, ct),
            cancellationToken);

    /// <summary>
    /// A create or an import without a key: validated whole before anything is written, nothing
    /// to save is answered at once, and a save that would pass a per-user limit
    /// (<see cref="RecipeLimit.RefusalAsync"/>) is refused whole. <paramref name="save"/> is how this
    /// operation writes its recipes.
    /// </summary>
    private async Task<RecipeResult<T>> AddAsync<T>(
        string userId,
        RecipeAddition<T> addition,
        Func<IReadOnlyList<Recipe>, CancellationToken, Task<IReadOnlyList<VersionedRecipe>>> save,
        CancellationToken cancellationToken)
    {
        if (addition.Draft(userId, NewId, clock.GetUtcNow(), out var toSave) is { } refused)
        {
            return refused;
        }

        if (toSave.Count == 0)
        {
            return addition.Answer([]);
        }

        if (await RecipeLimit.RefusalAsync(repository, userId, toSave, toSave.Count, cancellationToken) is { } refusal)
        {
            return RecipeResult<T>.LimitReached(refusal);
        }

        return addition.Answer(await save(toSave, cancellationToken));
    }
}

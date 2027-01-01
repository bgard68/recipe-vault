using System.Collections.Concurrent;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure;

namespace RecipeVault.Tests;

/// <summary>
/// A recipe store in memory, for tests. Shared by the unit and API suites (linked into the API
/// test project). <see cref="FailWith"/> makes every call throw, to exercise the 500 path.
/// <see cref="FailAddRangeAt"/> fails a batch part-way through, and <see cref="BeforeReplace"/>
/// runs between an update's read and its replace, to simulate a concurrent request.
/// </summary>
public sealed class InMemoryRecipeRepository(string backend = StorageBackends.LocalFile) : IRecipeRepository, IRecipeEraser
{
    private readonly ConcurrentDictionary<(string UserId, string Id), Recipe> _recipes = new();
    private readonly Lock _gate = new();
    private readonly HashSet<string> _samplesMarkers = new(StringComparer.Ordinal);

    public string Backend { get; } = backend;

    public Exception? FailWith { get; set; }

    /// <summary>Index of the recipe at which <see cref="AddRangeAsync"/> fails with <see cref="AddRangeFailure"/>.</summary>
    public int? FailAddRangeAt { get; set; }

    public Exception AddRangeFailure { get; } = new IOException("Simulated store failure part-way through a batch.");

    public Action<Recipe>? BeforeReplace { get; set; }

    /// <summary>Runs between a conditional delete's call and its version check (user id, recipe id).</summary>
    public Action<string, string>? BeforeDelete { get; set; }

    public int UpsertCount { get; private set; }

    public int AddRangeCount { get; private set; }

    public int ReplaceCount { get; private set; }

    public IReadOnlyList<Recipe> All => _recipes.Values.ToList();

    public void Add(Recipe recipe) => _recipes[(recipe.UserId, recipe.Id)] = recipe;

    public void Remove(string userId, string id) => _recipes.TryRemove((userId, id), out _);

    /// <summary>
    /// When set, <see cref="ListVersionedByUserAsync"/> waits until its token is cancelled (the client
    /// hanging up) and then throws the resulting <see cref="OperationCanceledException"/>.
    /// Completed when the call has started waiting.
    /// </summary>
    public TaskCompletionSource? ListWaitsForCancellation { get; set; }

    /// <summary>Runs before each <see cref="ListVersionedByUserAsync"/>, given the user id: to hold lists open.</summary>
    public Func<string, Task>? BeforeList { get; set; }

    public async Task<IReadOnlyList<VersionedRecipe>> ListVersionedByUserAsync(string userId, CancellationToken cancellationToken)
    {
        if (ListWaitsForCancellation is { } started)
        {
            return await WaitForCancellationAsync(started, cancellationToken);
        }

        if (BeforeList is { } before)
        {
            await before(userId);
        }

        ThrowIfFailing();
        IReadOnlyList<VersionedRecipe> list = _recipes.Values
            .Where(r => r.UserId == userId)
            .OrderByDescending(r => r.UpdatedAt, StringComparer.Ordinal)
            .Select(Versioned)
            .ToList();
        return list;
    }

    /// <summary>Runs before each <see cref="CountByUserAsync"/>, given its token: to count, delay or fail it.</summary>
    public Func<CancellationToken, Task>? BeforeCount { get; set; }

    public async Task<int> CountByUserAsync(string userId, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        if (BeforeCount is { } before)
        {
            await before(cancellationToken);
        }

        return _recipes.Keys.Count(k => k.UserId == userId);
    }

    public Task<VersionedRecipe> UpsertAsync(Recipe recipe, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        UpsertCount++;
        _recipes[(recipe.UserId, recipe.Id)] = recipe;
        return Task.FromResult(new VersionedRecipe(recipe, RecipeContentVersion.Of(recipe)));
    }

    public Task<bool> DeleteAsync(string userId, string id, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        return Task.FromResult(_recipes.TryRemove((userId, id), out _));
    }

    public int DeleteIfMatchCount { get; private set; }

    public Task<DeleteStatus> DeleteIfMatchAsync(string userId, string id, string version, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        DeleteIfMatchCount++;
        BeforeDelete?.Invoke(userId, id);
        lock (_gate)
        {
            if (!_recipes.TryGetValue((userId, id), out var stored))
            {
                return Task.FromResult(DeleteStatus.NotFound);
            }

            if (RecipeContentVersion.Of(stored) != version)
            {
                return Task.FromResult(DeleteStatus.Conflict);
            }

            _recipes.TryRemove((userId, id), out _);
            return Task.FromResult(DeleteStatus.Deleted);
        }
    }

    /// <summary>Runs before each <see cref="GetForUpdateAsync"/>, given the user and recipe ids: to hold updates open.</summary>
    public Func<string, string, Task>? BeforeGetForUpdate { get; set; }

    public async Task<VersionedRecipe?> GetForUpdateAsync(string userId, string id, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        if (BeforeGetForUpdate is { } before)
        {
            await before(userId, id);
        }

        var recipe = _recipes.GetValueOrDefault((userId, id));
        return recipe is null ? null : new VersionedRecipe(recipe, RecipeContentVersion.Of(recipe));
    }

    public Task<ReplaceOutcome> ReplaceAsync(Recipe recipe, string version, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        ReplaceCount++;

        // Like the real stores: one recipe too large to store is refused before anything is written.
        RecipeBatchLimit.EnsureRecipeFits(RecipeBatchLimit.SerializedBytes([recipe]));
        BeforeReplace?.Invoke(recipe);
        lock (_gate)
        {
            var key = (recipe.UserId, recipe.Id);
            if (!_recipes.TryGetValue(key, out var stored))
            {
                return Task.FromResult(ReplaceOutcome.NotFound);
            }

            if (RecipeContentVersion.Of(stored) != version)
            {
                return Task.FromResult(ReplaceOutcome.Conflict);
            }

            _recipes[key] = recipe;
            return Task.FromResult(ReplaceOutcome.Replaced(recipe, RecipeContentVersion.Of(recipe)));
        }
    }

    public Task<IReadOnlyList<VersionedRecipe>> AddRangeAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        AddRangeCount++;

        // Like the real stores: a recipe of another user is a caller bug, refused before anything
        // is written (ArgumentException), and a batch too large for one save is refused whole.
        RequireOwner(userId, recipes);
        RecipeBatchLimit.EnsureFits(recipes);
        lock (_gate)
        {
            var added = new List<(string, string)>();
            foreach (var (recipe, index) in recipes.Select((r, i) => (r, i)))
            {
                var key = (userId, recipe.Id);
                var injected = index == FailAddRangeAt;
                if (injected || !_recipes.TryAdd(key, recipe))
                {
                    // All or nothing, like a Cosmos transactional batch: undo what this call added.
                    added.ForEach(k => _recipes.TryRemove(k, out _));

                    // A taken id fails the whole batch as the real stores do (an
                    // InvalidOperationException: the local file's own, Cosmos's CosmosBatchException).
                    throw injected
                        ? AddRangeFailure
                        : new InvalidOperationException("A recipe in the batch already exists; nothing was saved.");
                }

                added.Add(key);
            }
        }

        return Task.FromResult<IReadOnlyList<VersionedRecipe>>(recipes.Select(Versioned).ToList());
    }

    public int AddRangeIfAbsentCount { get; private set; }

    /// <summary>When set, <see cref="AddRangeIfAbsentAsync"/> throws it (after counting the call) and writes nothing.</summary>
    public Exception? FailAddRangeIfAbsentWith { get; set; }

    /// <summary>Runs after <see cref="AddRangeIfAbsentAsync"/> has written, e.g. to cancel the caller's token.</summary>
    public Action? AfterAddRangeIfAbsent { get; set; }

    public Task<IReadOnlyList<VersionedRecipe>?> AddRangeIfAbsentAsync(string userId, IReadOnlyList<Recipe> recipes, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        RequireOwner(userId, recipes);
        RecipeBatchLimit.EnsureFits(recipes);
        lock (_gate)
        {
            AddRangeIfAbsentCount++;
            if (FailAddRangeIfAbsentWith is { } failure)
            {
                throw failure;
            }

            // Like the real stores: one taken id and nothing is written.
            if (recipes.Any(r => _recipes.ContainsKey((userId, r.Id))))
            {
                return Task.FromResult<IReadOnlyList<VersionedRecipe>?>(null);
            }

            foreach (var recipe in recipes)
            {
                _recipes[(userId, recipe.Id)] = recipe;
            }

            AfterAddRangeIfAbsent?.Invoke();
            return Task.FromResult<IReadOnlyList<VersionedRecipe>?>(
                recipes.Select(r => new VersionedRecipe(r, RecipeContentVersion.Of(r))).ToList());
        }
    }

    /// <summary>What <see cref="GetManyAsync"/> makes of a recipe, null to leave it out: for an incomplete or old answer.</summary>
    public Func<Recipe, Recipe?>? AsReadByGetMany { get; set; }

    public Task<IReadOnlyList<VersionedRecipe>> GetManyAsync(string userId, IReadOnlyList<string> ids, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        IReadOnlyList<VersionedRecipe> found = ids.Distinct(StringComparer.Ordinal)
            .Select(id => _recipes.GetValueOrDefault((userId, id)))
            .OfType<Recipe>()
            .Select(recipe => AsReadByGetMany is { } read ? read(recipe) : recipe)
            .OfType<Recipe>()
            .Select(Versioned)
            .ToList();
        return Task.FromResult(found);
    }

    /// <summary>Users whose "samples added" marker is recorded.</summary>
    public bool HasSamplesMarker(string userId)
    {
        lock (_gate)
        {
            return _samplesMarkers.Contains(userId);
        }
    }

    public int SeedSamplesCount { get; private set; }

    public Task<bool> SeedSamplesOnceAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        RequireOwner(userId, samples);
        lock (_gate)
        {
            SeedSamplesCount++;
            if (!_samplesMarkers.Add(userId))
            {
                return Task.FromResult(false);
            }

            // Like the real stores: only samples the user does not have; never overwrite.
            foreach (var sample in samples)
            {
                _recipes.TryAdd((userId, sample.Id), sample);
            }

            return Task.FromResult(true);
        }
    }

    /// <summary>Like the real stores: the samples are only loaded when the marker is missing.</summary>
    public async Task<bool> SeedSamplesOnceAsync(
        string userId, Func<CancellationToken, Task<IReadOnlyList<Recipe>>> loadSamples, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        return await SeedSamplesOnceAsync(userId, HasSamplesMarker(userId) ? [] : await loadSamples(cancellationToken), cancellationToken);
    }

    public Task<IReadOnlyList<VersionedRecipe>> RestoreSamplesAsync(string userId, IReadOnlyList<Recipe> samples, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        RequireOwner(userId, samples);
        RecipeBatchLimit.EnsureFits(samples);
        lock (_gate)
        {
            foreach (var sample in samples)
            {
                _recipes[(userId, sample.Id)] = sample;
            }

            _samplesMarkers.Add(userId);
            return Task.FromResult<IReadOnlyList<VersionedRecipe>>(samples.Select(Versioned).ToList());
        }
    }

    public Task<int> DeleteAllRecipesAsync(string userId, CancellationToken cancellationToken)
    {
        ThrowIfFailing();
        lock (_gate)
        {
            var deleted = 0;
            foreach (var key in _recipes.Keys.Where(k => k.UserId == userId).ToList())
            {
                deleted += _recipes.TryRemove(key, out _) ? 1 : 0;
            }

            return Task.FromResult(deleted);
        }
    }

    private static VersionedRecipe Versioned(Recipe recipe) => new(recipe, RecipeContentVersion.Of(recipe));

    private static void RequireOwner(string userId, IReadOnlyList<Recipe> recipes)
    {
        if (recipes.Any(r => r.UserId != userId))
        {
            throw new ArgumentException("Every recipe in the batch must belong to the given user.", nameof(recipes));
        }
    }

    private static async Task<IReadOnlyList<VersionedRecipe>> WaitForCancellationAsync(TaskCompletionSource started, CancellationToken cancellationToken)
    {
        started.TrySetResult();
        await Task.Delay(Timeout.Infinite, cancellationToken);
        throw new InvalidOperationException("Unreachable: an infinite delay only ends by cancellation.");
    }

    private void ThrowIfFailing()
    {
        if (FailWith is not null)
        {
            throw FailWith;
        }
    }

    public static Recipe Sample(string userId, string id, string title = "Toast", string updatedAt = "2025-01-01T00:00:00.000Z") =>
        new(
            Id: id,
            UserId: userId,
            Title: title,
            Description: "Bread, heated.",
            Category: "Breakfast",
            Difficulty: "Easy",
            PrepTime: 1,
            CookTime: 3,
            Servings: 1,
            Rating: 4,
            Favorite: false,
            Tags: ["quick"],
            Ingredients: [new Ingredient("i-1", "2", "slices", "bread")],
            Steps: ["Toast it."],
            Notes: string.Empty,
            ImageUrl: null,
            SourceUrl: null,
            CreatedAt: "2025-01-01T00:00:00.000Z",
            UpdatedAt: updatedAt);
}

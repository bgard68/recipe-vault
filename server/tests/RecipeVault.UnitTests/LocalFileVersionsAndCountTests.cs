using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Infrastructure.Samples;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The local-file store, like Cosmos: every multi-recipe read and write returns the same version
/// a single read gives for that recipe, the recipe count is the user's alone, and the per-user
/// cap holds through the services.
/// </summary>
public sealed class LocalFileVersionsAndCountTests : IDisposable
{
    private const string User = "u";
    private static readonly CancellationToken None = CancellationToken.None;
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-versions-" + Guid.NewGuid().ToString("N"));
    private readonly FakeTimeProvider _clock = new(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero));

    private string DataFile => Path.Combine(_directory, "recipes.json");

    public void Dispose()
    {
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    private static async Task AssertMatchesPointReads(LocalFileRecipeRepository store, IEnumerable<VersionedRecipe> recipes)
    {
        foreach (var recipe in recipes)
        {
            var read = await store.GetForUpdateAsync(User, recipe.Recipe.Id, None);
            // The version is a hash of the stored JSON, so equal versions also mean equal content.
            Assert.Equal(read!.Version, recipe.Version);
        }
    }

    [Fact]
    public async Task List_get_many_add_range_and_restore_versions_match_a_point_read()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        var added = await store.AddRangeAsync(User, [InMemoryRecipeRepository.Sample(User, "a"), InMemoryRecipeRepository.Sample(User, "b")], None);
        var keyed = await store.AddRangeIfAbsentAsync(User, [InMemoryRecipeRepository.Sample(User, "c")], None);
        var restored = await store.RestoreSamplesAsync(User, new SampleRecipeCatalog().ForUser(User), None);

        await AssertMatchesPointReads(store, added);
        await AssertMatchesPointReads(store, keyed!);
        await AssertMatchesPointReads(store, restored);
        await AssertMatchesPointReads(store, await store.GetManyAsync(User, ["b", "a"], None));
        var listed = await store.ListVersionedByUserAsync(User, None);
        // Every recipe written, and newest updatedAt first.
        Assert.Equal(
            added.Concat(keyed!).Concat(restored).Select(v => v.Recipe.Id).Order(StringComparer.Ordinal),
            listed.Select(v => v.Recipe.Id).Order(StringComparer.Ordinal));
        Assert.Equal(
            listed.OrderByDescending(v => v.Recipe.UpdatedAt, StringComparer.Ordinal).Select(v => v.Recipe.Id),
            listed.Select(v => v.Recipe.Id));
        await AssertMatchesPointReads(store, listed);
    }

    [Fact]
    public async Task Count_is_the_users_recipes_only()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        await store.AddRangeAsync(User, [InMemoryRecipeRepository.Sample(User, "a"), InMemoryRecipeRepository.Sample(User, "b")], None);
        await store.UpsertAsync(InMemoryRecipeRepository.Sample("other", "c"), None);

        // The samples marker sidecar is not a recipe.
        await store.SeedSamplesOnceAsync(User, [], None);

        Assert.Equal(2, await store.CountByUserAsync(User, None));
        Assert.Equal(1, await store.CountByUserAsync("other", None));
        Assert.Equal(0, await store.CountByUserAsync("nobody", None));
    }

    [Fact]
    public async Task The_cap_holds_on_create_import_restore_and_keyed_writes()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        using var keys = new LocalFileIdempotencyStore(DataFile, _clock);
        var samples = new TestSampleRecipes { Originals = [InMemoryRecipeRepository.Sample(string.Empty, "seed-x")] };
        var service = new RecipeService(store, samples, _clock);
        var keyed = new IdempotentRecipeService(store, keys, _clock);
        for (var batch = 0; batch < RecipeService.MaxRecipesPerUser / RecipeService.MaxImportCount; batch++)
        {
            await store.AddRangeAsync(
                User,
                Enumerable.Range(0, RecipeService.MaxImportCount).Select(i => InMemoryRecipeRepository.Sample(User, $"r-{batch}-{i}")).ToList(),
                None);
        }

        Assert.Equal(RecipeService.MaxRecipesPerUser, await store.CountByUserAsync(User, None));
        Assert.Equal(RecipeResultStatus.LimitReached, (await service.CreateAsync(User, new RecipeInput(Title: "T"), None)).Status);
        Assert.Equal(RecipeResultStatus.LimitReached, (await service.ImportAsync(User, [new RecipeInput(Title: "T")], None)).Status);
        Assert.Equal(RecipeResultStatus.LimitReached, (await service.RestoreSamplesAsync(User, SampleRestoreMode.Missing, None)).Status);
        Assert.Equal(RecipeResultStatus.LimitReached, (await keyed.CreateAsync(User, "local-file-key-0001", new RecipeInput(Title: "T"), None)).Result.Status);
        Assert.Equal(RecipeResultStatus.LimitReached, (await keyed.ImportAsync(User, "local-file-key-0002", [new RecipeInput(Title: "T")], None)).Result.Status);
        Assert.Equal(RecipeService.MaxRecipesPerUser, await store.CountByUserAsync(User, None));
    }
}

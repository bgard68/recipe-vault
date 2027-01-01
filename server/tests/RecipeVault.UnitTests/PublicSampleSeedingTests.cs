using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// New accounts are given the public recipes meant for them, all or none; accounts that have had their
/// samples neither pay for those recipes nor depend on them.
/// </summary>
public sealed class PublicSampleSeedingTests : PublishingTestBase, IDisposable
{
    private const string New = "new-user";
    private const string Now = "2026-01-02T03:04:05.000Z";

    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-public-seed-" + Guid.NewGuid().ToString("N"));
    private readonly RecipeService _accounts;

    public PublicSampleSeedingTests()
    {
        _samples.Originals = [InMemoryRecipeRepository.Sample("template", "seed-1", "Sample 1")];
        _accounts = new RecipeService(_recipes, _samples, _clock, _publicSamples);
    }

    public void Dispose()
    {
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    private async Task<IReadOnlyList<Recipe>> ListAsync(string userId, RecipeService? service = null) =>
        (await (service ?? _accounts).ListAsync(userId, RecipeQuery.None, None)).Recipes();

    [Fact]
    public async Task A_new_account_gets_a_plain_copy_of_the_recipes_meant_for_it()
    {
        var hash = await SavePhotoAsync(1);
        _recipes.Add(Stored() with { Title = "Given", Rating = 5, Favorite = true, Notes = "Private" });
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, "r-2", "Demo only"));
        var publicId = (await PublishAsync(choices: Choices(inDemo: false, forNewAccounts: true, photo: hash))).Publication.PublicId;
        await PublishAsync("r-2");

        var recipes = await ListAsync(New);

        Assert.Equal(["Given", "Sample 1"], recipes.Select(r => r.Title).Order(StringComparer.Ordinal));
        var copy = recipes.Single(r => r.Title == "Given");
        Assert.Equal((publicId, New, 0, false, null, ""), (copy.Id, copy.UserId, copy.Rating, copy.Favorite, copy.Photo, copy.Notes));
        Assert.Equal((Now, Now, "1"), (copy.CreatedAt, copy.UpdatedAt, copy.Ingredients.Single().Id));
    }

    [Fact]
    public async Task The_owner_is_never_given_copies()
    {
        await PublishAsync(choices: Choices(forNewAccounts: true));

        Assert.Equal(["Sample 1", "Toast"], (await ListAsync(Me)).Select(r => r.Title).Order(StringComparer.Ordinal));
        await _accounts.RestoreSamplesAsync(Me, SampleRestoreMode.Reset, None);
        Assert.DoesNotContain(_recipes.All, r => r.Id.StartsWith("seed-pub-", StringComparison.Ordinal));
    }

    [Fact]
    public async Task With_nothing_public_a_new_account_gets_the_built_in_samples()
    {
        Assert.Equal(["Sample 1"], (await ListAsync(New)).Select(r => r.Title));
    }

    [Fact]
    public async Task While_the_public_recipes_cannot_be_read_nothing_is_seeded_and_the_next_list_makes_up_for_it()
    {
        await PublishAsync(choices: Choices(forNewAccounts: true));
        _store.Before = _ => throw new RecipeStoreException(
            RecipeStoreFailureKind.Unavailable, retryAfter: null, activityId: null, new IOException("down"));

        await Assert.ThrowsAsync<RecipeStoreException>(() => ListAsync(New));

        Assert.False(_recipes.HasSamplesMarker(New));
        Assert.DoesNotContain(_recipes.All, r => r.UserId == New);
        _store.Before = null;
        _clock.Advance(TimeSpan.FromSeconds(10));
        Assert.Equal(2, (await ListAsync(New)).Count);
    }

    /// <summary>Over the real local store: the in-memory one would only show that the test double is right.</summary>
    [Fact]
    public async Task An_account_that_has_its_samples_never_asks_for_the_public_recipes()
    {
        using var file = new LocalFileRecipeRepository(Path.Combine(_directory, "recipes.json"));
        var service = new RecipeService(file, _samples, _clock, _publicSamples);
        await PublishAsync(choices: Choices(forNewAccounts: true));
        Assert.Equal(2, (await ListAsync(New, service)).Count);
        var calls = _store.CallsOf(InMemoryPublicationStore.List);
        _clock.Advance(TimeSpan.FromHours(1));
        _store.Before = _ => throw new IOException("down");

        Assert.Equal(2, (await ListAsync(New, service)).Count);

        Assert.Equal(calls, _store.CallsOf(InMemoryPublicationStore.List));
    }

    /// <summary>The interface's own version of the call would load them on every list, and this wrapper is what the app uses.</summary>
    [Fact]
    public async Task The_wrapper_around_the_Cosmos_store_loads_the_samples_only_once()
    {
        IRecipeRepository wrapped = new CosmosFailureTranslatingRecipeRepository(_recipes);
        var loads = 0;
        Task<IReadOnlyList<Recipe>> LoadAsync(CancellationToken cancellationToken)
        {
            loads++;
            return Task.FromResult<IReadOnlyList<Recipe>>([InMemoryRecipeRepository.Sample(New, "seed-1")]);
        }

        Assert.True(await wrapped.SeedSamplesOnceAsync(New, LoadAsync, None));
        Assert.False(await wrapped.SeedSamplesOnceAsync(New, LoadAsync, None));

        Assert.Equal(1, loads);
    }

    [Fact]
    public async Task Restoring_gives_an_existing_account_the_public_recipes_too()
    {
        await ListAsync(New);
        await PublishAsync(choices: Choices(forNewAccounts: true));
        Assert.Single(await ListAsync(New));

        var restored = await _accounts.RestoreSamplesAsync(New, SampleRestoreMode.Missing, None);

        Assert.Equal(["Toast"], restored.Value!.Select(r => r.Title));
        Assert.Equal(2, (await ListAsync(New)).Count);
    }
}

using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Infrastructure.LocalFile;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// The limits of what is kept for one account, which <see cref="DeletedRecipeService"/> sets after each delete,
/// over PostgreSQL with many deletes at once. The shares and the publications are the local file's here: these
/// tests are not about them.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class PostgresDeletedRecipeLimitTests : IDisposable
{
    private static readonly CancellationToken None = CancellationToken.None;

    private readonly string _directory = Directory.CreateTempSubdirectory("rv-pg-deleted-").FullName;
    private readonly PostgresDeletedRecipeSteps _steps;
    private readonly LocalFileRecipeShareStore _shares;
    private readonly LocalFilePublicationStore _publications;
    private readonly LocalFileBuiltInLinkStore _links;
    private readonly DeletedRecipeService _service;

    public PostgresDeletedRecipeLimitTests(PostgresFixture fixture)
    {
        _steps = new PostgresDeletedRecipeSteps(fixture);
        var file = Path.Combine(_directory, "recipes.json");
        _shares = new LocalFileRecipeShareStore(file, _steps.Clock);
        _publications = new LocalFilePublicationStore(file);
        _links = new LocalFileBuiltInLinkStore(file);
        var sharing = new RecipeSharingService(_steps.Recipes, _shares);
        var photos = new RecipePhotoService(_steps.Recipes, _steps.Photos, _steps.Clock);
        var cache = new PublicRecipeCache(_publications, new PublishingOwner(() => null), _steps.Clock, _links);
        _service = new DeletedRecipeService(
            _steps.Deleted,
            _steps.Recipes,
            sharing,
            photos,
            _steps.Photos,
            new PublicationRemovalService(_publications, _steps.Recipes, cache, _links),
            removal: null!, // Only for a delete for good, which none of these is.
            _steps.Clock,
            isOn: () => true);
    }

    public void Dispose()
    {
        _shares.Dispose();
        _publications.Dispose();
        _links.Dispose();
        Directory.Delete(_directory, recursive: true);
    }

    private async Task<string> DeleteAsync(string user, string id)
    {
        var result = await _service.DeleteAsync(user, id, expectedVersion: null, mustBeKept: true, None);
        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        return result.Value!.DeletedId!;
    }

    /// <summary>Keeps recipes past the service, a minute apart and oldest first, each with that many characters of notes.</summary>
    private async Task<List<string>> KeepAsync(string user, int count, int notes = 0)
    {
        var ids = new List<string>();
        for (var i = 0; i < count; i++)
        {
            await _steps.Recipes.UpsertAsync(TestRecipes.Make(user, $"old-{i}") with { Notes = new string('n', notes) }, None);
            ids.Add(await _steps.MoveAsync(user, $"old-{i}"));
            _steps.Clock.Advance(TimeSpan.FromMinutes(1));
        }

        return ids;
    }

    private async Task<string[]> DeleteAtOnceAsync(string user, int count, int notes = 0)
    {
        for (var i = 0; i < count; i++)
        {
            await _steps.Recipes.UpsertAsync(TestRecipes.Make(user, $"new-{i}") with { Notes = new string('n', notes) }, None);
        }

        return await Task.WhenAll(Enumerable.Range(0, count).Select(i => Task.Run(() => DeleteAsync(user, $"new-{i}"))));
    }

    [Fact]
    public async Task Of_many_deletes_at_once_the_newest_100_stay_and_exactly_the_oldest_go()
    {
        var user = TestRecipes.NewUserId("limit-count");
        var old = await KeepAsync(user, DeletedRecipeService.MaxKept - 2);

        var added = await DeleteAtOnceAsync(user, 12);

        var kept = (await _steps.Deleted.ListAsync(user, None)).Select(d => d.Id);
        Assert.Equal(old.Skip(10).Concat(added).Order(StringComparer.Ordinal), kept.Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task Of_many_large_deletes_at_once_20_megabytes_stay_and_exactly_the_oldest_go()
    {
        const int notes = 1_000_000;
        var user = TestRecipes.NewUserId("limit-bytes");
        var old = await KeepAsync(user, 18, notes);

        var added = await DeleteAtOnceAsync(user, 6, notes);

        // Each is a little over a million bytes, so 19 of them fit.
        var kept = await _steps.Deleted.ListAsync(user, None);
        Assert.InRange(kept.Sum(d => d.Bytes), 19_000_000, DeletedRecipeService.MaxKeptBytes);
        Assert.Equal(old.Skip(5).Concat(added).Order(StringComparer.Ordinal), kept.Select(d => d.Id).Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task A_restore_asked_for_many_times_at_once_gives_one_recipe_and_one_answer()
    {
        var user = TestRecipes.NewUserId("limit-restore");
        await _steps.AddAsync(user);
        var id = await DeleteAsync(user, PostgresDeletedRecipeSteps.Id);

        var results = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => Task.Run(() => _service.RestoreAsync(user, id, None))));

        Assert.All(results, r => Assert.Equal((RestoreResultStatus.Ok, PostgresDeletedRecipeSteps.Id, false), (r.Status, r.Recipe!.Id, r.NewId)));
        Assert.Single(results.Select(r => r.Version).Distinct());
        Assert.Equal(1, await _steps.Recipes.CountByUserAsync(user, None));
    }
}

using RecipeVault.Application.Account;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.PostgresUsage;
using RecipeVault.Tests;
using Xunit;
using Xunit.Abstractions;

namespace RecipeVault.PostgresTests;

/// <summary>
/// What is read from the database for a change that is refused. The traffic of a month is limited for all
/// users together, and a refused delete costs its sender nothing, so it must not read a large document.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class BytesReadTests
{
    private const string Id = PostgresDeletedRecipeSteps.Id;
    private const string Other = "\"another version\"";
    private const int Large = 300_000;

    /// <summary>Some columns and the protocol around them: far below the document, and no exact number of the driver's.</summary>
    private const int Small = 5_000;

    private static readonly CancellationToken None = CancellationToken.None;

    private readonly PostgresFixture _fixture;
    private readonly ITestOutputHelper _output;
    private readonly PostgresDeletedRecipeSteps _steps;
    private readonly PostgresUserDocumentStore _documents;

    public BytesReadTests(PostgresFixture fixture, ITestOutputHelper output)
    {
        _fixture = fixture;
        _output = output;
        _steps = new PostgresDeletedRecipeSteps(fixture);
        _documents = new PostgresUserDocumentStore(_steps.Database);
    }

    /// <summary>A user with a recipe of about 300 kB that has a picture.</summary>
    private async Task<VersionedRecipe> NewLargeRecipeAsync()
    {
        var recipe = TestRecipes.Make(TestRecipes.NewUserId("bytes"), Id) with { Notes = new string('n', Large) };
        var saved = await _steps.Recipes.UpsertAsync(recipe, None);
        var photo = TestJpeg.Photo(1);
        var outcome = await _steps.Photos.TrySaveAsync(recipe with { Photo = photo.Hash }, saved.Version, photo, None);
        return new VersionedRecipe(outcome.Recipe!, outcome.Version!);
    }

    private async Task<(T Answer, long Bytes)> MeasureAsync<T>(string what, Func<Task<T>> call)
    {
        var read = 0L;
        using var meter = new PostgresTrafficMeter(bytes => Interlocked.Add(ref read, bytes));
        Assert.True(meter.IsCounting);
        var answer = await call();
        var bytes = Interlocked.Read(ref read);
        _output.WriteLine($"{what}: {bytes} bytes read");
        return (answer, bytes);
    }

    /// <summary>The services the endpoints call, over the PostgreSQL stores.</summary>
    private DeletedRecipeService Service(bool keeps)
    {
        var (recipes, clock) = (_steps.Recipes, _steps.Clock);
        var publications = new PostgresPublicationStore(_steps.Database);
        var links = new PostgresBuiltInLinkStore(_steps.Database);
        var service = new RecipeService(recipes, new NoSamples(), clock);
        var sharing = new RecipeSharingService(recipes, new PostgresRecipeShareStore(_steps.Database, clock));
        var photos = new RecipePhotoService(recipes, _steps.Photos, clock);
        var unpublishing = new PublicationRemovalService(
            publications, recipes, new PublicRecipeCache(publications, new PublishingOwner(() => null), clock, links), links);
        var userData = new UserDataService(
            new PostgresRecipeEraser(_steps.Database), new PostgresIdempotencyStore(_steps.Database), _documents, sharing);
        var removal = new PublishedRecipeRemovalService(
            new RecipeRemovalService(
                new RecipeDeletionService(service, sharing), new SampleRestoreService(service, sharing), userData, photos),
            photos,
            unpublishing);
        return new DeletedRecipeService(_steps.Deleted, recipes, sharing, photos, _steps.Photos, unpublishing, removal, clock, () => keeps);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_delete_refused_for_its_version_reads_no_recipe(bool keeps)
    {
        var saved = await NewLargeRecipeAsync();
        var user = saved.Recipe.UserId;
        var before = await _fixture.EverythingOfAsync(user);
        var service = Service(keeps);

        var (answers, bytes) = await MeasureAsync(
            $"10 refused deletes, kept for 30 days: {keeps}",
            async () =>
            {
                var results = new List<RecipeResult<RecipeDeleted>>();
                for (var i = 0; i < 10; i++)
                {
                    results.Add(await service.DeleteAsync(user, Id, Other, mustBeKept: false, None));
                }

                return results;
            });

        Assert.All(answers, a => Assert.Equal((RecipeResultStatus.PreconditionFailed, saved.Version), (a.Status, a.Version)));
        Assert.InRange(bytes, 1, 10 * Small);
        Assert.Equal(before, await _fixture.EverythingOfAsync(user));
        Assert.Equal(RecipeResultStatus.Ok, (await service.DeleteAsync(user, Id, saved.Version, mustBeKept: false, None)).Status);
    }

    private async Task<string> ChangeAsync(string call, VersionedRecipe saved, string version) => call switch
    {
        "save" => (await _steps.Recipes.ReplaceAsync(saved.Recipe, version, None)).Status.ToString(),
        "delete" => (await _steps.Recipes.DeleteIfMatchAsync(saved.Recipe.UserId, Id, version, None)).ToString(),
        "delete with undo" => (await _steps.TryMoveAsync(saved.Recipe.UserId, version: version)).Status.ToString(),
        "save photo" => (await _steps.Photos.TrySaveAsync(saved.Recipe, version, TestJpeg.Photo(2), None)).Status.ToString(),
        "remove photo" => (await _steps.Photos.TryRemoveAsync(saved.Recipe, version, None)).Status.ToString(),
        _ => throw new ArgumentOutOfRangeException(nameof(call)),
    };

    /// <summary>The store's own check, under the lock: what decides when the recipe changes after the service has looked.</summary>
    [Theory]
    [InlineData("save")]
    [InlineData("delete")]
    [InlineData("delete with undo")]
    [InlineData("save photo")]
    [InlineData("remove photo")]
    public async Task A_change_the_store_refuses_reads_no_recipe(string call)
    {
        var saved = await NewLargeRecipeAsync();
        var before = await _fixture.EverythingOfAsync(saved.Recipe.UserId);

        // The second cannot be stored at all, so no document has it.
        foreach (var version in new[] { Other, "\"\0\"" })
        {
            var (answer, bytes) = await MeasureAsync($"{call}, refused", () => ChangeAsync(call, saved, version));

            Assert.Equal("Conflict", answer);
            Assert.InRange(bytes, 1, Small);
        }

        Assert.Equal(before, await _fixture.EverythingOfAsync(saved.Recipe.UserId));
    }

    /// <summary>It is at the right version when the call comes, and no longer when the call gets the lock.</summary>
    [Theory]
    [InlineData("save")]
    [InlineData("delete")]
    [InlineData("delete with undo")]
    [InlineData("save photo")]
    [InlineData("remove photo")]
    public async Task A_change_that_waited_and_then_lost_reads_no_recipe(string call)
    {
        var saved = await NewLargeRecipeAsync();
        await using var holder = await Holder.StartAsync(_fixture);
        await holder.ChangeAsync(saved.Recipe.UserId, Id);

        var (answer, bytes) = await MeasureAsync(
            $"{call}, behind another change",
            async () =>
            {
                var change = Task.Run(() => ChangeAsync(call, saved, saved.Version));
                await _fixture.UntilBlockedAsync();
                await holder.CommitAsync();
                return await change;
            });

        // The test's own looks at who is waiting are counted too, a row of a few bytes each.
        Assert.Equal("Conflict", answer);
        Assert.InRange(bytes, 1, Large / 4);
    }

    /// <summary>So that the numbers above mean something, and because the fields this version does not know are kept from it.</summary>
    [Fact]
    public async Task A_save_that_goes_ahead_reads_the_recipe_once()
    {
        var saved = await NewLargeRecipeAsync();

        var (answer, bytes) = await MeasureAsync("save, done", () => ChangeAsync("save", saved, saved.Version));

        Assert.Equal("Replaced", answer);
        Assert.InRange(bytes, Large, Large + Small);
    }

    [Fact]
    public async Task A_refused_save_of_a_users_document_does_not_read_it()
    {
        var user = TestRecipes.NewUserId("bytes");
        var plan = new MealPlan([new MealPlanEntry("e-1", "2027-01-04", "r-1", new string('t', Large), 4)]);
        var version = await _documents.TryCreateAsync(user, "meal-plan", plan, None);

        var (answer, bytes) = await MeasureAsync(
            "meal plan, refused", () => _documents.TryReplaceAsync(user, "meal-plan", MealPlan.Empty, Other, None));

        Assert.Null(answer);
        Assert.InRange(bytes, 1, Small);
        Assert.NotNull(await _documents.TryReplaceAsync(user, "meal-plan", MealPlan.Empty, version!, None));
    }

    /// <summary>A recipe never expires by itself, but the table could hold one that does.</summary>
    [Fact]
    public async Task The_version_alone_and_the_whole_recipe_agree_on_what_has_expired()
    {
        var user = TestRecipes.NewUserId("bytes");
        var saved = await _steps.AddAsync(user);
        var end = _steps.Clock.GetUtcNow().AddMinutes(10);
        await _fixture.AdminAsync(
            "UPDATE recipevault.documents SET expires_at = $3 WHERE partition = $1 AND id = $2", user, Id, end.UtcDateTime);

        foreach (var (step, expected) in new[] { (TimeSpan.FromMilliseconds(599_999), saved.Version), (TimeSpan.FromMilliseconds(1), null) })
        {
            _steps.Clock.Advance(step);

            Assert.Equal(expected, (await _steps.Recipes.GetForUpdateAsync(user, Id, None))?.Version);
            Assert.Equal(expected, await _steps.Recipes.GetVersionAsync(user, Id, None));
        }
    }

    private sealed class NoSamples : ISampleRecipeSource
    {
        public IReadOnlyList<Recipe> ForUser(string userId) => [];
    }
}

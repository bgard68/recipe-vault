using RecipeVault.Application.Account;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>A recipe that goes is not public any more, and only then, and only for its own owner.</summary>
public sealed class PublishedRecipeRemovalTests : PublishingTestBase
{
    private const string Other = "user-2";

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Deleting_unpublishes_also_while_publishing_is_off(bool conditional)
    {
        await PublishAsync();
        _configured = "";

        if (conditional)
        {
            var version = (await _recipes.GetForUpdateAsync(Me, Id, None))!.Version;
            Assert.Equal(RecipeResultStatus.Ok, (await _removal.DeleteIfMatchAsync(Me, Id, version, None)).Status);
        }
        else
        {
            Assert.True(await _removal.DeleteAsync(Me, Id, None));
        }

        Assert.Empty(_store.All);
        _configured = Me;
        Assert.Empty(await PublicTitlesAsync());
    }

    [Fact]
    public async Task A_refused_delete_leaves_the_recipe_public()
    {
        await PublishAsync();

        var result = await _removal.DeleteIfMatchAsync(Me, Id, "another version", None);

        Assert.Equal(RecipeResultStatus.PreconditionFailed, result.Status);
        Assert.Equal(["Toast"], await PublicTitlesAsync());
    }

    /// <summary>Every account has the same sample ids.</summary>
    [Fact]
    public async Task Another_user_who_deletes_the_same_id_changes_nothing()
    {
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, "seed-1", "Mine"));
        _recipes.Add(InMemoryRecipeRepository.Sample(Other, "seed-1", "Theirs"));
        await PublishAsync("seed-1");

        Assert.True(await _removal.DeleteAsync(Other, "seed-1", None));
        await _removal.DeleteAsync(Other, "seed-1", None);
        await _removal.RemovePhotoAsync(Other, "seed-1", None);
        await _removal.DeleteUserDataAsync(Other, UserDataParts.Recipes, None);

        Assert.Equal(["Mine"], await PublicTitlesAsync());
    }

    [Theory]
    [InlineData("list")]
    [InlineData("get")]
    [InlineData("delete")]
    public async Task Delete_all_unpublishes_everything_and_a_failure_is_finished_by_the_same_call(string failing)
    {
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, "r-2"));
        await PublishAsync();
        await PublishAsync("r-2");
        _store.Before = call => call == failing ? throw new IOException("down") : Task.CompletedTask;
        await Assert.ThrowsAsync<IOException>(() => _removal.DeleteUserDataAsync(Me, UserDataParts.Recipes, None));
        _store.Before = null;

        await _removal.DeleteUserDataAsync(Me, UserDataParts.Recipes, None);

        Assert.Empty(_store.All);
        Assert.Empty(_recipes.All);
    }

    [Fact]
    public async Task Deleting_only_other_data_leaves_the_recipes_public()
    {
        await PublishAsync();

        await _removal.DeleteUserDataAsync(Me, UserDataParts.MealPlan, None);

        Assert.Single(_store.All);
    }

    /// <summary>The recipe goes first, so the same request finds it gone the second time and must still clean up.</summary>
    [Fact]
    public async Task A_failure_between_the_recipe_and_its_public_copy_is_finished_by_the_same_request()
    {
        await PublishAsync();
        _store.Before = _ => throw new IOException("down");
        await Record.ExceptionAsync(() => _removal.DeleteAsync(Me, Id, None));
        Assert.Empty(_recipes.All);
        _store.Before = null;

        Assert.False(await _removal.DeleteAsync(Me, Id, None));

        Assert.Empty(_store.All);
    }

    [Fact]
    public async Task Removing_the_picture_removes_its_public_copy_and_replacing_it_does_not()
    {
        var first = await SavePhotoAsync(1);
        var published = (await PublishAsync(choices: Choices(photo: first))).Publication;

        await SavePhotoAsync(2);
        Assert.NotNull(await _publicPhotos.FindAsync(first, None));

        await _removal.RemovePhotoAsync(Me, Id, None);

        Assert.Null(await _publicPhotos.FindAsync(first, None));
        var stored = _store.All.Single();
        Assert.Equal((published.PublicId, null), (stored.PublicId, stored.Content.Photo));
        Assert.Null(await _store.GetPhotoAsync(Me, Id, None));
    }

    [Fact]
    public async Task A_samples_reset_removes_the_public_picture_and_leaves_the_recipe_public()
    {
        await AddSamples();
        var hash = await SavePhotoAsync(1, "seed-1");
        await PublishAsync("seed-1", Choices(photo: hash));
        _clock.Advance(TimeSpan.FromSeconds(1));

        await _removal.RestoreSamplesAsync(Me, SampleRestoreMode.Missing, None);
        Assert.NotNull(await _publicPhotos.FindAsync(hash, None));
        await _removal.RestoreSamplesAsync(Me, SampleRestoreMode.Reset, None);

        Assert.Null(Stored("seed-1").Photo);
        Assert.Null(await _publicPhotos.FindAsync(hash, None));
        Assert.Equal(["Sample 1"], await PublicTitlesAsync());
    }

    /// <summary>
    /// The store gives up on a write, a visitor loads what is still public, and then the write lands after
    /// all. Whoever asks again finds the work done, and the visitors must not go on seeing the old state.
    /// </summary>
    private async Task WriteLandsLateAsync(string write, Func<Task> request)
    {
        _store.Before = call => call == write
            ? throw new RecipeStoreException(RecipeStoreFailureKind.Unavailable, retryAfter: null, activityId: null, new TimeoutException())
            : Task.CompletedTask;
        await Assert.ThrowsAsync<RecipeStoreException>(request);
        _store.Before = null;
        var seen = Assert.Single((await _cache.GetAsync(None)).Publications);
        if (seen.Content.Photo is { } hash)
        {
            Assert.NotNull(await _publicPhotos.FindAsync(hash, None));
        }

        // Straight to the store, as Cosmos DB would finish it: nothing here knows of it.
        var publication = (await _store.ListAsync(None)).Single();
        Assert.True(write == InMemoryPublicationStore.Delete
            ? await _store.TryDeleteAsync(publication, None)
            : await _store.TrySaveAsync(
                publication.Publication with { Content = publication.Publication.Content with { Photo = null } }, publication, photo: null, None));
    }

    [Theory]
    [InlineData("take back")]
    [InlineData("delete")]
    [InlineData("delete all")]
    [InlineData("open the list")]
    public async Task A_removal_that_landed_late_is_not_public_after_the_next_request(string next)
    {
        await PublishAsync();
        await WriteLandsLateAsync(InMemoryPublicationStore.Delete, () => _unpublishing.RemoveAsync(Me, Id, None));

        await (next switch
        {
            "take back" => _unpublishing.RemoveAsync(Me, Id, None),
            "delete" => _removal.DeleteAsync(Me, Id, None),
            "delete all" => _unpublishing.RemoveAllAsync(Me, None),
            _ => (Task)_publishing.ListAsync(Me, None),
        });

        Assert.Empty(await PublicTitlesAsync());
    }

    [Fact]
    public async Task A_picture_whose_removal_landed_late_is_not_public_after_the_next_reset()
    {
        await AddSamples();
        var hash = await SavePhotoAsync(1, "seed-1");
        await PublishAsync("seed-1", Choices(photo: hash));
        _clock.Advance(TimeSpan.FromSeconds(1));
        await WriteLandsLateAsync(
            InMemoryPublicationStore.Save, () => _removal.RestoreSamplesAsync(Me, SampleRestoreMode.Reset, None));

        _clock.Advance(TimeSpan.FromSeconds(1));
        await _removal.RestoreSamplesAsync(Me, SampleRestoreMode.Reset, None);

        Assert.Null(await _publicPhotos.FindAsync(hash, None));
    }

    /// <summary>Everybody's deletes ask whether something is public; only the owner's may cost a new load.</summary>
    [Fact]
    public async Task Other_users_deletes_do_not_make_the_public_recipes_load_again()
    {
        await PublishAsync();
        var before = await _cache.GetAsync(None);

        await _removal.DeleteAsync(Other, Id, None);
        await _removal.RemovePhotoAsync(Other, Id, None);
        await _removal.DeleteUserDataAsync(Other, UserDataParts.Recipes, None);
        await _publishing.ListAsync(Other, None);

        Assert.Same(before, await _cache.GetAsync(None));
    }

    /// <summary>The owner learned nothing new then, and visitors keep a list while the store has trouble.</summary>
    [Fact]
    public async Task A_list_that_cannot_be_read_leaves_the_public_recipes_as_they_are()
    {
        await PublishAsync();
        var before = await _cache.GetAsync(None);
        _store.Before = _ => throw new RecipeStoreException(
            RecipeStoreFailureKind.Unavailable, retryAfter: null, activityId: null, new TimeoutException());

        await Assert.ThrowsAsync<RecipeStoreException>(() => _publishing.ListAsync(Me, None));

        Assert.Same(before, await _cache.GetAsync(None));
    }

    /// <summary>The recipe is still there when the first look finds nothing public.</summary>
    [Fact]
    public async Task One_published_while_everything_is_being_deleted_does_not_stay_public()
    {
        _store.After = async call =>
        {
            Assert.Equal(InMemoryPublicationStore.List, call);
            _store.After = null;
            await PublishAsync();
        };

        await _removal.DeleteUserDataAsync(Me, UserDataParts.Recipes, None);

        Assert.Empty(_store.All);
        Assert.Empty(_recipes.All);
    }

    /// <summary>The recipe or its picture is already gone, so giving up now would leave the public copy.</summary>
    [Theory]
    [InlineData("delete")]
    [InlineData("delete this version")]
    [InlineData("remove the picture")]
    [InlineData("reset")]
    public async Task A_caller_who_leaves_after_the_change_does_not_stop_the_clean_up(string way)
    {
        await AddSamples();
        var hash = await SavePhotoAsync(1, "seed-1");
        await PublishAsync("seed-1", Choices(photo: hash));
        var version = (await _recipes.GetForUpdateAsync(Me, "seed-1", None))!.Version;
        _clock.Advance(TimeSpan.FromSeconds(1));
        using var leaving = new CancellationTokenSource();
        _store.Before = _ => leaving.CancelAsync();

        await (way switch
        {
            "delete" => _removal.DeleteAsync(Me, "seed-1", leaving.Token),
            "delete this version" => _removal.DeleteIfMatchAsync(Me, "seed-1", version, leaving.Token),
            "remove the picture" => _removal.RemovePhotoAsync(Me, "seed-1", leaving.Token),
            _ => (Task)_removal.RestoreSamplesAsync(Me, SampleRestoreMode.Reset, leaving.Token),
        });

        Assert.True(leaving.IsCancellationRequested);
        Assert.DoesNotContain(_store.All, p => p.Content.Photo is not null);
        Assert.Equal(way.StartsWith("delete", StringComparison.Ordinal) ? 0 : 1, _store.All.Count);
    }

    [Fact]
    public async Task A_publication_changed_meanwhile_is_removed_all_the_same()
    {
        await PublishAsync();
        _store.Before = async call =>
        {
            if (call == InMemoryPublicationStore.Delete)
            {
                _store.Before = null;
                await PublishAsync(choices: Choices(forNewAccounts: true));
            }
        };

        await _unpublishing.RemoveAsync(Me, Id, None);

        Assert.Empty(_store.All);
    }
}

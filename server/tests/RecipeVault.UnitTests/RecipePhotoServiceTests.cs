using RecipeVault.Application.Account;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// Saving, finding and removing a picture, also while another request changes the same recipe, and
/// that a picture goes with its recipe on every way a recipe can go, retries included.
/// </summary>
public sealed class RecipePhotoServiceTests : SharingTestBase
{
    private readonly InMemoryRecipePhotoStore _store;
    private readonly RecipePhotoService _photos;
    private readonly RecipeRemovalService _removal;

    public RecipePhotoServiceTests()
    {
        _store = new InMemoryRecipePhotoStore(_recipes);
        _photos = new RecipePhotoService(_recipes, _store, _clock);
        _removal = new RecipeRemovalService(_deletion, _restore, _userData, _photos);
    }

    private Recipe Stored(string id = Id) => _recipes.All.Single(r => r.UserId == Me && r.Id == id);

    private async Task SaveAsync(int number, string id = Id) =>
        Assert.Equal(RecipeResultStatus.Ok, (await _photos.SaveAsync(Me, id, TestJpeg.Photo(number), None)).Status);

    /// <summary>Changes the recipe in the store between a request's read and its write, the given number of times.</summary>
    private void ChangeMeanwhile(int times)
    {
        _recipes.BeforeReplace = _ =>
        {
            if (times-- > 0)
            {
                _recipes.Add(Stored() with { Notes = $"changed, {times} to go" });
            }
        };
    }

    [Fact]
    public async Task Saving_names_the_picture_in_the_recipe_and_changes_nothing_else()
    {
        var before = Stored();

        var result = await _photos.SaveAsync(Me, Id, TestJpeg.Photo(1), None);

        Assert.Equal(before with { Photo = TestJpeg.Photo(1).Hash, UpdatedAt = "2026-01-02T03:04:05.000Z" }, result.Value);
        Assert.Equal(result.Value, Stored());
        Assert.Equal(result.Version, (await _recipes.GetForUpdateAsync(Me, Id, None))!.Version);
        Assert.Equal(TestJpeg.Photo(1).Hash, (await _photos.FindAsync(Me, Id, None))!.Hash);
    }

    [Fact]
    public async Task The_same_picture_again_writes_nothing()
    {
        await SaveAsync(1);
        var writes = _recipes.ReplaceCount;
        var before = Stored();
        _clock.Advance(TimeSpan.FromMinutes(1));

        await SaveAsync(1);

        Assert.Equal(writes, _recipes.ReplaceCount);
        Assert.Same(before, Stored());
    }

    /// <summary>The local store can lose the picture of a recipe that names one, if it is stopped between its two files.</summary>
    [Fact]
    public async Task The_same_picture_again_is_stored_when_it_was_lost()
    {
        _recipes.Add(Stored() with { Photo = TestJpeg.Photo(1).Hash });
        Assert.Null(await _photos.FindAsync(Me, Id, None));

        await SaveAsync(1);

        Assert.NotNull(await _photos.FindAsync(Me, Id, None));
    }

    [Fact]
    public async Task A_change_meanwhile_is_kept_and_the_picture_saved_on_the_next_try()
    {
        ChangeMeanwhile(times: 2);

        await SaveAsync(1);

        Assert.Equal(("changed, 0 to go", TestJpeg.Photo(1).Hash), (Stored().Notes, Stored().Photo));
    }

    [Fact]
    public async Task A_recipe_that_keeps_changing_is_a_conflict_after_three_tries()
    {
        await SaveAsync(1);
        var writes = _recipes.ReplaceCount;
        ChangeMeanwhile(times: 6);

        var save = await _photos.SaveAsync(Me, Id, TestJpeg.Photo(2), None);
        var remove = await _photos.RemoveAsync(Me, Id, None);

        Assert.Equal((RecipeResultStatus.Conflict, RecipeResultStatus.Conflict), (save.Status, remove.Status));
        Assert.Equal(writes + 6, _recipes.ReplaceCount);
        Assert.Equal(TestJpeg.Photo(1).Hash, (await _photos.FindAsync(Me, Id, None))!.Hash);
    }

    [Fact]
    public async Task Another_users_recipe_is_not_found_and_not_touched()
    {
        await SaveAsync(1);

        Assert.Equal(RecipeResultStatus.NotFound, (await _photos.SaveAsync("user-2", Id, TestJpeg.Photo(2), None)).Status);
        Assert.Equal(RecipeResultStatus.NotFound, (await _photos.RemoveAsync("user-2", Id, None)).Status);
        Assert.Null(await _photos.FindAsync("user-2", Id, None));

        Assert.Equal([(Me, Id)], _store.Keys);
        Assert.Equal(TestJpeg.Photo(1).Hash, Stored().Photo);
    }

    [Fact]
    public async Task The_101st_picture_is_refused_and_replacing_one_is_not()
    {
        for (var i = 0; i < RecipePhotoService.MaxPhotosPerUser; i++)
        {
            _recipes.Add(InMemoryRecipeRepository.Sample(Me, "full-" + i));
            await SaveAsync(i, "full-" + i);
        }

        var result = await _photos.SaveAsync(Me, Id, TestJpeg.Photo(200), None);

        Assert.Equal((RecipeResultStatus.LimitReached, RecipePhotoService.LimitReachedMessage), (result.Status, result.Error));
        Assert.Null(Stored().Photo);
        await SaveAsync(201, "full-0");
        Assert.Equal(RecipeResultStatus.Ok, (await _photos.RemoveAsync(Me, "full-1", None)).Status);
        await SaveAsync(200);
        Assert.Equal(100, _store.Keys.Count);
    }

    [Fact]
    public async Task Removing_takes_the_picture_and_its_name_and_can_be_repeated()
    {
        await SaveAsync(1);

        var first = await _photos.RemoveAsync(Me, Id, None);
        var writes = _recipes.ReplaceCount;
        var second = await _photos.RemoveAsync(Me, Id, None);

        Assert.Equal((RecipeResultStatus.Ok, RecipeResultStatus.Ok), (first.Status, second.Status));
        Assert.Null(first.Value!.Photo);
        Assert.Equal(first.Version, second.Version);
        Assert.Equal(writes, _recipes.ReplaceCount);
        Assert.Empty(_store.Keys);
    }

    [Fact]
    public async Task A_picture_that_no_recipe_names_is_never_shown()
    {
        _store.Add(Me, Id, TestJpeg.Photo(1).Hash, [1]);
        Assert.Null(await _photos.FindAsync(Me, Id, None));

        _recipes.Add(Stored() with { Photo = TestJpeg.Photo(2).Hash });
        Assert.Null(await _photos.FindAsync(Me, Id, None));
    }

    [Fact]
    public async Task A_picture_replaced_between_the_two_reads_is_found_on_the_second_look()
    {
        await SaveAsync(1);
        var changed = false;
        _store.Before = async _ =>
        {
            if (!changed)
            {
                changed = true;
                await SaveAsync(2);
            }
        };

        Assert.Equal(TestJpeg.Photo(2).Hash, (await _photos.FindAsync(Me, Id, None))!.Hash);
    }

    /// <summary>The body of an update has no place for a picture, so an older tab's save keeps the one there is.</summary>
    [Fact]
    public async Task An_update_of_the_recipe_keeps_its_picture()
    {
        await SaveAsync(1);

        var update = await _service.UpdateAsync(Me, Id, new RecipeInput() { Title = "Bread" }, None);

        Assert.Equal(("Bread", TestJpeg.Photo(1).Hash), (update.Value!.Title, update.Value.Photo));
        Assert.NotNull(await _photos.FindAsync(Me, Id, None));
    }

    public static TheoryData<string> Removals => ["delete", "delete if match", "reset", "my data"];

    /// <summary>Gives the user two samples with a picture each, then takes them away in the named way.</summary>
    private Func<Task> Removing(string way) => way switch
    {
        "delete" => () => _removal.DeleteAsync(Me, "seed-1", None),
        "delete if match" => async () =>
            await _removal.DeleteIfMatchAsync(Me, "seed-1", (await _recipes.GetForUpdateAsync(Me, "seed-1", None))?.Version ?? "gone", None),
        "reset" => () => _removal.RestoreSamplesAsync(Me, SampleRestoreMode.Reset, None),
        "my data" => () => _removal.DeleteUserDataAsync(Me, UserDataParts.Recipes, None),
        _ => throw new ArgumentOutOfRangeException(nameof(way), way, null),
    };

    private async Task AddSampleWithPictureAsync()
    {
        await AddSamples();
        await SaveAsync(1, "seed-1");
    }

    [Theory]
    [MemberData(nameof(Removals))]
    public async Task A_recipe_that_goes_takes_its_picture_with_it(string way)
    {
        await AddSampleWithPictureAsync();

        await Removing(way)();

        Assert.Empty(_store.Keys);
        Assert.DoesNotContain(_recipes.All, r => r.Photo is not null);
    }

    /// <summary>
    /// The clean-up first reads and then deletes; whichever fails, the recipe has already gone, and the
    /// same request again takes the picture too.
    /// </summary>
    [Theory]
    [MemberData(nameof(Removals))]
    public async Task A_picture_left_behind_by_a_failure_goes_on_the_retry(string way)
    {
        foreach (var failing in new[] { 1, 2 })
        {
            await AddSampleWithPictureAsync();
            var start = _store.Calls;
            _store.Before = call => call == start + failing ? Task.FromException(new IOException("Simulated.")) : Task.CompletedTask;

            await Assert.ThrowsAsync<IOException>(Removing(way));
            Assert.Equal([(Me, "seed-1")], _store.Keys);
            Assert.DoesNotContain(_recipes.All, r => r.Photo is not null);

            await Removing(way)();
            Assert.Empty(_store.Keys);

            await _restore.RestoreAsync(Me, SampleRestoreMode.Missing, None);
        }
    }

    /// <summary>The recipe is already gone, so hanging up must not leave its picture behind.</summary>
    [Fact]
    public async Task The_clean_up_after_a_delete_is_not_cancelled_with_the_request()
    {
        await SaveAsync(1);
        using var request = new CancellationTokenSource();
        _shares.Before = _ =>
        {
            request.Cancel();
            return Task.CompletedTask;
        };

        Assert.True(await _removal.DeleteAsync(Me, Id, request.Token));

        Assert.True(request.IsCancellationRequested);
        Assert.Empty(_store.Keys);
    }

    /// <summary>A 429 promises that nothing was done, which is not so after the delete: the web app would show the recipe again.</summary>
    [Fact]
    public async Task A_throttled_clean_up_after_a_delete_is_reported_as_unavailable()
    {
        await SaveAsync(1);
        _store.Before = _ => Task.FromException(new RecipeStoreException(RecipeStoreFailureKind.Throttled, TimeSpan.FromSeconds(1), null, new IOException("Simulated.")));

        var first = await Assert.ThrowsAsync<RecipeStoreException>(() => _removal.DeleteAsync(Me, Id, None));
        var retry = await Assert.ThrowsAsync<RecipeStoreException>(() => _removal.DeleteAsync(Me, Id, None));

        Assert.Equal((RecipeStoreFailureKind.Unavailable, RecipeStoreFailureKind.Throttled), (first.Kind, retry.Kind));
    }

    [Fact]
    public async Task A_refused_delete_keeps_the_picture()
    {
        await SaveAsync(1);

        Assert.Equal(RecipeResultStatus.PreconditionFailed, (await _removal.DeleteIfMatchAsync(Me, Id, "another version", None)).Status);

        Assert.NotNull(await _photos.FindAsync(Me, Id, None));
    }

    [Fact]
    public async Task Putting_missing_samples_back_removes_no_picture()
    {
        await AddSampleWithPictureAsync();
        await SaveAsync(2);

        await _removal.RestoreSamplesAsync(Me, SampleRestoreMode.Missing, None);

        Assert.Equal([(Me, Id), (Me, "seed-1")], _store.Keys);
    }

    [Fact]
    public async Task A_reset_leaves_the_pictures_of_the_users_own_recipes()
    {
        await AddSampleWithPictureAsync();
        await SaveAsync(2);

        await _removal.RestoreSamplesAsync(Me, SampleRestoreMode.Reset, None);

        Assert.Equal([(Me, Id)], _store.Keys);
        Assert.NotNull(await _photos.FindAsync(Me, Id, None));
    }

    [Fact]
    public async Task Deleting_only_the_shopping_list_or_another_users_data_leaves_the_pictures()
    {
        await SaveAsync(1);

        await _removal.DeleteUserDataAsync(Me, UserDataParts.ShoppingList, None);
        await _removal.DeleteUserDataAsync("user-2", UserDataParts.Recipes, None);

        Assert.Equal([(Me, Id)], _store.Keys);
    }

    /// <summary>A sample can come back, with a new picture, while the clean-up after its delete still runs.</summary>
    [Fact]
    public async Task A_clean_up_never_removes_a_picture_saved_meanwhile()
    {
        await SaveAsync(1);
        _recipes.Remove(Me, Id);
        var reads = 0;
        _recipes.BeforeGetForUpdate = async (_, _) =>
        {
            if (++reads == 1)
            {
                _recipes.Add(InMemoryRecipeRepository.Sample(Me, Id));
                await SaveAsync(2);
                _recipes.Remove(Me, Id);
            }
        };

        await _photos.RemoveStaleAsync(Me, Id, None);

        Assert.Equal([(Me, Id)], _store.Keys);
    }
}

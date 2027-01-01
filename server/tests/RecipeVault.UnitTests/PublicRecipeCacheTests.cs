using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The public recipes in memory: never older than the last change, however the two overlap, and never
/// a reason to ask a store in trouble again and again.
/// </summary>
public sealed class PublicRecipeCacheTests : PublishingTestBase
{
    private int Lists => _store.CallsOf(InMemoryPublicationStore.List);

    private static TaskCompletionSource Signal() => new(TaskCreationOptions.RunContinuationsAsynchronously);

    /// <summary>
    /// Holds the next list after the store has read it, so it has the state of now. Set the second to let it go on.
    /// </summary>
    private (Task Read, TaskCompletionSource GoOn) HoldNextList()
    {
        var read = Signal();
        var goOn = Signal();
        _store.After = async call =>
        {
            if (call == InMemoryPublicationStore.List)
            {
                _store.After = null;
                read.SetResult();
                await goOn.Task;
            }
        };
        return (read.Task, goOn);
    }

    [Fact]
    public async Task Requests_share_one_read_until_ten_minutes_are_over()
    {
        await PublishAsync();
        var before = Lists;

        await Task.WhenAll(Enumerable.Range(0, 20).Select(_ => _cache.GetAsync(None)));
        _clock.Advance(PublicRecipeCache.Lifetime - TimeSpan.FromSeconds(1));
        await _cache.GetAsync(None);
        Assert.Equal(before + 1, Lists);

        _clock.Advance(TimeSpan.FromSeconds(1));
        await _cache.GetAsync(None);
        Assert.Equal(before + 2, Lists);
    }

    [Fact]
    public async Task The_recipes_are_listed_oldest_first_and_an_update_does_not_move_one()
    {
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, "r-2", "Tea"));
        await PublishAsync("r-2");
        _clock.Advance(TimeSpan.FromSeconds(1));
        await PublishAsync();
        _clock.Advance(TimeSpan.FromSeconds(1));
        await PublishAsync("r-2", Choices(forNewAccounts: true));

        Assert.Equal(["Tea", "Toast"], await PublicTitlesAsync());
    }

    [Fact]
    public async Task A_load_that_began_before_a_change_is_neither_joined_nor_kept_after_it()
    {
        await PublishAsync();
        var (read, goOn) = HoldNextList();
        var old = _cache.GetAsync(None);
        await read;

        await _unpublishing.RemoveAsync(Me, Id, None);

        // While the old load is still running, and again once it is done.
        Assert.Empty((await _cache.GetAsync(None)).Publications);
        goOn.SetResult();
        await old;
        Assert.Empty((await _cache.GetAsync(None)).Publications);
    }

    /// <summary>A timeout after the store has done its part, or a request that was given up on.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_write_that_fails_after_it_was_stored_still_drops_the_snapshot(bool cancelled)
    {
        Assert.Empty(await PublicTitlesAsync());
        _store.After = call =>
        {
            if (call != InMemoryPublicationStore.Save)
            {
                return Task.CompletedTask;
            }

            _store.After = null;
            throw cancelled ? new OperationCanceledException() : new RecipeStoreException(
                RecipeStoreFailureKind.Unavailable, retryAfter: null, activityId: null, new TimeoutException());
        };

        await Assert.ThrowsAnyAsync<Exception>(() => _publishing.PublishAsync(Me, Id, Choices(), None));

        Assert.Equal(["Toast"], await PublicTitlesAsync());
    }

    [Fact]
    public async Task After_a_failed_load_the_store_is_left_alone_for_ten_seconds_but_the_owner_is_not_held_back()
    {
        _store.Before = _ => throw new IOException("down");
        await Assert.ThrowsAsync<IOException>(() => _cache.GetAsync(None));
        _store.Before = null;
        var before = Lists;

        _clock.Advance(TimeSpan.FromSeconds(4));
        var refused = await Assert.ThrowsAsync<RecipeStoreException>(() => _cache.GetAsync(None));
        Assert.Equal((RecipeStoreFailureKind.Unavailable, TimeSpan.FromSeconds(6)), (refused.Kind, refused.RetryAfter));
        Assert.Equal(before, Lists);
        Assert.Empty(await _publishing.ListAsync(Me, None));

        _clock.Advance(TimeSpan.FromSeconds(6));
        Assert.Empty(await PublicTitlesAsync());
    }

    [Fact]
    public async Task A_caller_who_leaves_does_not_stop_the_load_for_the_others()
    {
        await PublishAsync();
        var (read, goOn) = HoldNextList();
        using var leaving = new CancellationTokenSource();
        var first = _cache.GetAsync(leaving.Token);
        await read;
        var second = _cache.GetAsync(None);

        await leaving.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => first);
        goOn.SetResult();

        Assert.Single((await second).Publications);
    }

    /// <summary>What one owner left behind does not come back with the next, nor while there is none.</summary>
    [Fact]
    public async Task Only_the_configured_owner_s_recipes_are_public()
    {
        var hash = await SavePhotoAsync(1);
        await PublishAsync(choices: Choices(forNewAccounts: true, photo: hash));
        Assert.Single(await PublicTitlesAsync());

        foreach (var setting in new[] { null, "", "  ", "user-2", "USER-1" })
        {
            _configured = setting;
            Assert.Empty(await PublicTitlesAsync());
            Assert.Null(await _publicPhotos.FindAsync(hash, None));
            Assert.Empty(await _publicSamples.ForUserAsync("someone", None));
        }

        _configured = Me;
        Assert.Single(await PublicTitlesAsync());
    }

    [Fact]
    public async Task A_picture_is_read_once_and_only_when_it_is_asked_for()
    {
        var hash = await SavePhotoAsync(1);
        await PublishAsync(choices: Choices(photo: hash));

        await _cache.GetAsync(None);
        Assert.Equal(0, _store.CallsOf(InMemoryPublicationStore.Photo));

        await Task.WhenAll(Enumerable.Range(0, 10).Select(_ => _publicPhotos.FindAsync(hash, None)));
        _clock.Advance(PublicRecipeCache.Lifetime);
        Assert.Equal(hash, (await _publicPhotos.FindAsync(hash, None))!.Hash);
        Assert.Equal(1, _store.CallsOf(InMemoryPublicationStore.Photo));
    }

    /// <summary>Anyone who got the new picture under the old hash would keep it for a day.</summary>
    [Fact]
    public async Task A_picture_replaced_behind_the_snapshot_is_not_given_out_under_the_old_hash()
    {
        var hash = await SavePhotoAsync(1);
        await PublishAsync(choices: Choices(photo: hash));
        await _cache.GetAsync(None);
        var stored = (await _store.GetAsync(Me, Id, None))!;
        var other = TestJpeg.Photo(2);
        var replacement = stored.Publication with { Content = stored.Publication.Content with { Photo = other.Hash } };
        Assert.True(await _store.TrySaveAsync(replacement, stored, new PublicPhoto(other.Hash, other.Bytes), None));

        Assert.Null(await _publicPhotos.FindAsync(hash, None));
    }

    [Fact]
    public async Task A_picture_that_could_not_be_read_is_asked_for_again()
    {
        var hash = await SavePhotoAsync(1);
        await PublishAsync(choices: Choices(photo: hash));
        _store.Before = call => call == InMemoryPublicationStore.Photo ? throw new IOException("down") : Task.CompletedTask;
        await Assert.ThrowsAsync<IOException>(() => _publicPhotos.FindAsync(hash, None));
        _store.Before = null;

        Assert.NotNull(await _publicPhotos.FindAsync(hash, None));
    }

    [Theory]
    [InlineData("")]
    [InlineData("0123456789abcde")]
    [InlineData("0123456789abcdef0")]
    [InlineData("0123456789ABCDEF")]
    [InlineData("../../etc/passwd")]
    public async Task Text_that_cannot_be_a_hash_never_reaches_the_store(string hash)
    {
        Assert.Null(await _publicPhotos.FindAsync(hash, None));

        Assert.Equal(0, Lists);
    }
}

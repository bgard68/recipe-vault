using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// Made-up links that cost no read, and real ones that are never taken for made up. What counts is the number
/// of times the database is touched: <see cref="_lists"/> for the list of all links, and the calls of the store.
/// </summary>
public sealed class KnownShareLinksTests : SharingTestBase
{
    private static readonly TimeSpan Again = TimeSpan.FromHours(24);
    private readonly TestChangeMark _mark;
    private readonly KnownShareLinks _filter;
    private int _lists;
    private Func<Task>? _beforeList;
    private Func<Task>? _afterList;
    private bool _tooMany;

    public KnownShareLinksTests()
    {
        _mark = new TestChangeMark(_clock);
        _filter = Process();
    }

    private KnownShareLinks Process() => new(ListAsync, _mark, Again, _clock);

    private async Task<IReadOnlyCollection<string>?> ListAsync(CancellationToken cancellationToken)
    {
        Interlocked.Increment(ref _lists);
        await (_beforeList?.Invoke() ?? Task.CompletedTask);
        var hashes = _shares.Lookups.Select(l => l.Lookup.TokenHash).ToList();
        await (_afterList?.Invoke() ?? Task.CompletedTask);
        return _tooMany ? null : hashes;
    }

    private async Task<bool> OpensAsync(string token, ShareLinkFilter? filter = null) =>
        await new SharedRecipeReader(_recipes, _shares, filter ?? _filter).ReadAsync(token, None) is not null;

    private async Task<string> ShareAsync(ShareLinkFilter? filter = null)
    {
        var result = await new RecipeSharingService(_recipes, _shares, filter ?? _filter).TurnOnAsync(Me, Id, None);
        Assert.Equal(ShareLinkStatus.Created, result.Status);
        return result.Token!;
    }

    [Fact]
    public async Task A_thousand_made_up_links_in_a_day_cost_one_read()
    {
        for (var i = 0; i < 1000; i++)
        {
            Assert.False(await OpensAsync(ShareToken.New()));
            _clock.Advance(TimeSpan.FromSeconds(80));
        }

        Assert.Equal((1, 0), (_lists, _shares.Calls));
        _clock.Advance(Again);
        Assert.False(await OpensAsync(ShareToken.New()));
        Assert.Equal((2, 0), (_lists, _shares.Calls));
    }

    [Fact]
    public async Task A_link_opens_the_moment_it_is_made_also_after_made_up_ones()
    {
        for (var i = 0; i < 20; i++)
        {
            Assert.False(await OpensAsync(ShareToken.New()));
            var token = await ShareAsync();
            Assert.True(await OpensAsync(token));
            _clock.Advance(TimeSpan.FromMilliseconds(i * 900));
        }
    }

    /// <summary>During a deployment: made by the old version, opened at the new one, whose clock may differ a little.</summary>
    [Theory]
    [InlineData(0)]
    [InlineData(-9)]
    [InlineData(9)]
    public async Task A_link_made_by_another_process_opens_here_at_once(int clockIsOffBySeconds)
    {
        var there = Process();
        Assert.False(await OpensAsync(ShareToken.New()));
        _clock.Advance(TimeSpan.FromHours(2));
        var token = await ShareAsync(there);
        _mark.Set(_clock.GetUtcNow() + TimeSpan.FromSeconds(clockIsOffBySeconds));

        Assert.True(await OpensAsync(token));
    }

    [Fact]
    public async Task A_link_made_while_the_list_is_being_read_opens()
    {
        string? token = null;
        _afterList = async () =>
        {
            _afterList = null;
            token = await ShareAsync();
        };

        Assert.False(await OpensAsync(ShareToken.New()));

        Assert.True(await OpensAsync(token!));
    }

    /// <summary>A list whose read began before the link existed must not decide, and nobody has to wait for it.</summary>
    [Fact]
    public async Task Who_comes_while_an_older_list_is_read_is_looked_up_in_the_store()
    {
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var reading = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _afterList = async () =>
        {
            _afterList = null;
            reading.SetResult();
            await release.Task;
        };
        var madeUp = OpensAsync(ShareToken.New());
        await reading.Task;
        var token = await ShareAsync();
        Assert.True(await OpensAsync(token).WaitAsync(TimeSpan.FromSeconds(30)));
        Assert.False(madeUp.IsCompleted);
        release.SetResult();

        Assert.False(await madeUp);
        Assert.True(await OpensAsync(token));
        Assert.Equal(1, _lists);
    }

    [Fact]
    public async Task A_flood_shares_the_reads()
    {
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _beforeList = () => release.Task;
        var all = Enumerable.Range(0, 200).Select(_ => OpensAsync(ShareToken.New())).ToList();
        release.SetResult();

        Assert.All(await Task.WhenAll(all), Assert.False);
        Assert.Equal(1, _lists);
    }

    [Fact]
    public async Task A_link_that_was_turned_off_stops_at_once_and_costs_one_read_more()
    {
        var token = await ShareAsync();
        Assert.True(await OpensAsync(token));
        _clock.Advance(TimeSpan.FromMinutes(1));
        Assert.False(await OpensAsync(ShareToken.New()));
        await _sharing.TurnOffAsync(Me, Id, None);
        _shares.ResetCalls();

        for (var i = 0; i < 10; i++)
        {
            Assert.False(await OpensAsync(token));
        }

        Assert.Equal(1, _shares.Calls);
    }

    /// <summary>Better a read for each than one real link refused.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Without_the_mark_or_with_too_many_links_the_store_is_asked(bool tooMany)
    {
        _mark.Unreadable = !tooMany;
        _tooMany = tooMany;
        Assert.False(await OpensAsync(ShareToken.New()));
        Assert.Equal(1, _shares.Calls);

        Assert.True(await OpensAsync(await ShareAsync()));
    }

    [Fact]
    public async Task A_list_that_cannot_be_read_refuses_nobody_and_is_tried_again()
    {
        var token = await ShareAsync();
        _beforeList = () => throw new RecipeStoreException(
            RecipeStoreFailureKind.Unavailable, retryAfter: null, activityId: null, new TimeoutException());
        await Assert.ThrowsAsync<RecipeStoreException>(() => OpensAsync(token));
        await Assert.ThrowsAsync<RecipeStoreException>(() => OpensAsync(ShareToken.New()));

        _beforeList = null;
        Assert.True(await OpensAsync(token));
    }

    [Fact]
    public async Task Somebody_who_gives_up_does_not_stop_the_others()
    {
        using var cancel = new CancellationTokenSource();
        await cancel.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => _filter.MayExistAsync(ShareToken.Hash(ShareToken.New()), cancel.Token));

        Assert.False(await OpensAsync(ShareToken.New()));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("' OR 1=1 --")]
    [InlineData("share:;\r\n")]
    public async Task What_is_not_a_token_touches_nothing(string? token)
    {
        Assert.Null(await new SharedRecipeReader(_recipes, _shares, _filter).ReadAsync(token, None));
        Assert.Equal((0, 0), (_lists, _shares.Calls));
    }
}

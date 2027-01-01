using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// How often the list of all links is read: with new links being made, with a database that fails, with callers
/// who leave, and with a clock that is set back.
/// </summary>
public sealed class KnownShareLinksLoadTests
{
    private readonly SteppingClock _clock = new();
    private readonly TestChangeMark _mark;
    private readonly KnownShareLinks _links;
    private readonly HashSet<string> _stored = [];
    private int _lists;
    private Func<CancellationToken, Task>? _beforeList;

    public KnownShareLinksLoadTests()
    {
        _mark = new TestChangeMark(_clock);
        _links = Process();
    }

    private static CancellationToken None => CancellationToken.None;

    private KnownShareLinks Process() => new(ListAsync, _mark, TimeSpan.FromHours(24), _clock);

    private async Task<IReadOnlyCollection<string>?> ListAsync(CancellationToken cancellationToken)
    {
        Interlocked.Increment(ref _lists);
        await (_beforeList?.Invoke(cancellationToken) ?? Task.CompletedTask);
        lock (_stored)
        {
            return [.. _stored];
        }
    }

    /// <summary>In the store first, then the mark: as <see cref="RecipeSharingService"/> does it.</summary>
    private string Make(KnownShareLinks process)
    {
        var hash = ShareToken.Hash(ShareToken.New());
        lock (_stored)
        {
            _stored.Add(hash);
        }

        process.LinkMade();
        return hash;
    }

    private Task<bool> MadeUp(KnownShareLinks? process = null) => (process ?? _links).MayExistAsync(ShareToken.Hash(ShareToken.New()), None);

    private static RecipeStoreException Unavailable() =>
        new(RecipeStoreFailureKind.Unavailable, retryAfter: null, activityId: null, new TimeoutException());

    /// <summary>The one hash is asked for instead, so no link is refused, and the whole list is not read again and again.</summary>
    [Fact]
    public async Task Made_up_links_right_after_a_new_one_do_not_read_the_list_each_time()
    {
        Assert.False(await MadeUp());
        var genuine = Make(_links);

        for (var i = 0; i < 100; i++)
        {
            Assert.True(await MadeUp());
            Assert.True(await _links.MayExistAsync(genuine, None));
        }

        Assert.Equal(1, _lists);
        _clock.Step(KnownShareLinks.BetweenReads);
        for (var i = 0; i < 100; i++)
        {
            Assert.False(await MadeUp());
        }

        Assert.Equal(2, _lists);
        Assert.True(await _links.MayExistAsync(genuine, None));
    }

    [Fact]
    public async Task Somebody_who_makes_links_all_the_time_causes_one_read_of_the_list_a_minute()
    {
        for (var second = 0; second < 600; second++)
        {
            Assert.True(await _links.MayExistAsync(Make(_links), None));
            await MadeUp();
            _clock.Step(TimeSpan.FromSeconds(1));
        }

        Assert.Equal(10, _lists);
    }

    [Fact]
    public async Task Twenty_who_wait_share_one_failure_and_after_the_second_there_is_a_pause()
    {
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _beforeList = async _ =>
        {
            await release.Task;
            throw Unavailable();
        };
        var waiting = Enumerable.Range(0, 20).Select(_ => MadeUp()).ToList();
        release.SetResult();

        foreach (var one in waiting)
        {
            await Assert.ThrowsAsync<RecipeStoreException>(() => one);
        }

        Assert.Equal(1, _lists);
        await Assert.ThrowsAsync<RecipeStoreException>(() => MadeUp());

        // The list may have the link or not: the store is to say, also when it is back before the pause is over.
        for (var i = 0; i < 20; i++)
        {
            Assert.True(await MadeUp());
        }

        Assert.Equal(2, _lists);
        _beforeList = null;
        _clock.Step(KnownShareLinks.RetryDelay);
        Assert.False(await MadeUp());
        Assert.Equal(3, _lists);
    }

    [Fact]
    public async Task A_caller_who_leaves_does_not_end_the_read_that_others_wait_for()
    {
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _beforeList = token => release.Task.WaitAsync(token);
        using var leaves = new CancellationTokenSource();
        var first = _links.MayExistAsync(ShareToken.Hash(ShareToken.New()), leaves.Token);
        var second = MadeUp();

        await leaves.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => first);
        release.SetResult();

        Assert.False(await second);
        Assert.Equal(1, _lists);
    }

    /// <summary>The list says it was read hours later than the link was made. It must not be believed.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_new_link_opens_after_the_clock_was_set_back(bool madeByAnotherProcess)
    {
        var there = Process();
        Assert.False(await MadeUp());
        _clock.Step(TimeSpan.FromHours(-5));

        var hash = Make(madeByAnotherProcess ? there : _links);

        Assert.True(await _links.MayExistAsync(hash, None));
        for (var hours = 0; hours < 30; hours++)
        {
            _clock.Step(TimeSpan.FromHours(1));
            Assert.True(await _links.MayExistAsync(hash, None));
        }
    }

    /// <summary>Not even the mark says anything here, because the clock reads the same for both links.</summary>
    [Fact]
    public async Task A_link_made_in_the_same_moment_as_the_last_one_opens()
    {
        Make(_links);
        Assert.False(await MadeUp());

        Assert.True(await _links.MayExistAsync(Make(_links), None));
    }

    [Fact]
    public async Task A_pause_does_not_last_for_hours_when_the_clock_is_set_back()
    {
        _beforeList = _ => throw Unavailable();
        await Assert.ThrowsAsync<RecipeStoreException>(() => MadeUp());
        await Assert.ThrowsAsync<RecipeStoreException>(() => MadeUp());
        _beforeList = null;

        _clock.Step(TimeSpan.FromHours(-5));

        Assert.False(await MadeUp());
    }

    /// <summary>Two processes, each making and opening links while anybody asks for made-up ones.</summary>
    [Fact]
    public async Task No_genuine_link_is_refused_in_a_race_of_two_processes()
    {
        // As a real clock: it never reads the same twice, which two processes could not tell apart.
        _clock.Moves = true;
        KnownShareLinks[] processes = [_links, Process()];
        await Task.WhenAll(Enumerable.Range(0, 8).Select(worker => Task.Run(async () =>
        {
            for (var i = 0; i < 300; i++)
            {
                var hash = Make(processes[worker % 2]);
                _clock.Step(TimeSpan.FromMilliseconds(worker == 0 && i % 50 == 0 ? 61_000 : 1));
                Assert.True(await processes[(worker + i) % 2].MayExistAsync(hash, None));
                await MadeUp(processes[i % 2]);
            }
        })));
    }

    /// <summary>A clock that can also go back, which the one of the test package refuses.</summary>
    private sealed class SteppingClock : TimeProvider
    {
        private long _ticks = new DateTimeOffset(2027, 1, 1, 12, 0, 0, TimeSpan.Zero).UtcTicks;

        public bool Moves { get; set; }

        public override DateTimeOffset GetUtcNow() =>
            new(Moves ? Interlocked.Increment(ref _ticks) : Interlocked.Read(ref _ticks), TimeSpan.Zero);

        public void Step(TimeSpan by) => Interlocked.Add(ref _ticks, by.Ticks);
    }
}

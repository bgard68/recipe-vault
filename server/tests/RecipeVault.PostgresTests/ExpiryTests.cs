using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Infrastructure.Postgres;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>Documents that end by themselves: not read, not in the way, and deleted in lots when the purge runs.</summary>
[Collection(PostgresCollection.Name)]
public sealed class ExpiryTests(PostgresFixture fixture)
{
    private const string Kind = "test-kind";

    private static readonly CancellationToken None = CancellationToken.None;

    /// <summary>Long ago, so that a purge by this clock finds nothing of another class's.</summary>
    private readonly FakeTimeProvider _clock = new(new DateTimeOffset(2001, 2, 3, 4, 5, 6, TimeSpan.Zero));

    private PostgresDatabase Database => new(fixture.Source, _clock);

    private DocumentWrite Expiring(string id, int minutes = 10) => new(id, Kind, "{}", ExpiresAt: _clock.GetUtcNow().AddMinutes(minutes));

    /// <summary>The documents for a new user, and none that an earlier test of this class left to expire.</summary>
    private async Task<string> StoreAsync(params DocumentWrite[] documents)
    {
        await fixture.AdminAsync("DELETE FROM recipevault.documents WHERE expires_at < '2002-01-01Z'");
        var user = TestRecipes.NewUserId("expiry");
        Assert.Equal(documents.Length, await Database.WriteAsync(user, (d, t) => d.InsertMissingAsync(documents, t), None));
        return user;
    }

    [Fact]
    public async Task A_document_is_there_until_its_time_and_gone_from_then_on()
    {
        var document = Expiring("x");
        var user = await StoreAsync(document, new DocumentWrite("stays", Kind, "{}"));

        _clock.Advance(TimeSpan.FromMinutes(10) - TimeSpan.FromMilliseconds(1));
        Assert.NotNull(await Database.ReadAsync(user, (d, t) => d.FindAsync("x", t), None));
        _clock.Advance(TimeSpan.FromMilliseconds(1));

        Assert.Null(await Database.ReadAsync(user, (d, t) => d.FindAsync("x", t), None));
        Assert.Null(await Database.ReadAsync(user, (d, t) => d.FindWithDataAsync("x", t), None));
        Assert.Equal(["stays"], (await Database.ReadAsync(user, (d, t) => d.FindManyAsync(Kind, ["x", "stays"], t), None)).Select(r => r.Id));
        Assert.Equal(["stays"], (await Database.ReadAsync(user, async (d, t) => await d.ListAsync(Kind, t).ToListAsync(t), None)).Select(r => r.Id));
        Assert.Equal(["stays"], (await Database.ReadAsync(user, (d, t) => d.PageAsync(Kind, null, 9, t), None)).Select(r => r.Id));
        Assert.Equal(1, await Database.ReadAsync(user, (d, t) => d.CountAsync(Kind, t), None));
        Assert.Equal(2, await Database.ReadAsync(user, (d, t) => d.BodyBytesAsync(Kind, [], t), None));
        Assert.Null(await Database.WriteAsync(user, (d, t) => d.LockAsync("x", t), None));
        Assert.Null(await Database.WriteAsync(user, (d, t) => d.LockVersionAsync("x", t), None));
        Assert.False(await Database.WriteAsync(user, (d, t) => d.ReplaceAsync(Expiring("x"), document.Version, t), None));
        Assert.False(await Database.WriteAsync(user, (d, t) => d.DeleteAsync("x", t), None));
        Assert.False(await Database.WriteAsync(user, (d, t) => d.DeleteVersionAsync("x", document.Version, t), None));
    }

    [Fact]
    public async Task The_reads_for_deleted_recipes_return_an_expired_one_with_its_time()
    {
        var document = Expiring("x");
        var user = await StoreAsync(document);
        _clock.Advance(TimeSpan.FromHours(1));

        var found = await Database.ReadAsync(user, (d, t) => d.FindAlsoExpiredAsync("x", t), None);

        Assert.Equal((document.Version, document.ExpiresAt), (found!.Version, found.ExpiresAt));
        Assert.Single(await Database.ReadAsync(user, async (d, t) => await d.ListAlsoExpiredAsync(Kind, t).ToListAsync(t), None));
    }

    [Fact]
    public async Task An_expired_document_does_not_hold_its_id_and_a_living_one_does()
    {
        var user = await StoreAsync(Expiring("x"));
        Assert.False(await Database.WriteAsync(user, (d, t) => d.InsertAsync(Expiring("x"), t), None));
        _clock.Advance(TimeSpan.FromMinutes(10));
        var second = Expiring("x");

        Assert.True(await Database.WriteAsync(user, (d, t) => d.InsertAsync(second, t), None));

        Assert.Equal(second.Version, (await Database.ReadAsync(user, (d, t) => d.FindAsync("x", t), None))!.Version);
        Assert.Equal(1, await fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task Deleting_a_kind_deletes_the_expired_ones_too_and_returns_the_others()
    {
        var user = await StoreAsync(Expiring("old"), Expiring("young", 60), new DocumentWrite("other", "other-kind", "{}"));
        _clock.Advance(TimeSpan.FromMinutes(30));

        Assert.Equal(["young"], await Database.WriteAsync(user, (d, t) => d.DeleteKindAsync(Kind, t), None));

        Assert.Equal(1, await fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task The_purge_deletes_what_has_expired_in_lots_and_skips_what_is_in_use()
    {
        var user = await StoreAsync([.. Enumerable.Range(0, PostgresPurge.LotSize + 20).Select(i => Expiring($"x-{i:000}"))]);
        await Database.WriteAsync(user, (d, t) => d.InsertMissingAsync([Expiring("young", 60), new DocumentWrite("stays", Kind, "{}")], t), None);
        _clock.Advance(TimeSpan.FromMinutes(30));
        var purge = new PostgresPurge(fixture.Source, _clock);

        await using (var holder = await Holder.StartAsync(fixture))
        {
            await holder.ChangeAsync(user, "x-000");
            Assert.False(await purge.RunAsync(maxLots: 1, None));
            Assert.Equal(22, await fixture.RowsOfAsync(user));
            Assert.True(await purge.RunAsync(maxLots: 9, None));
            Assert.Equal(3, await fixture.RowsOfAsync(user));
        }

        Assert.True(await purge.RunAsync(maxLots: 9, None));
        Assert.Equal(2, await fixture.RowsOfAsync(user));
    }

    [Fact]
    public async Task The_first_call_of_the_app_and_of_each_day_purges()
    {
        var log = new ListLogger();
        var user = await StoreAsync(Expiring("a"), Expiring("b", 20));
        var database = new PostgresDatabase(
            fixture.Source, _clock, new PostgresDailyPurge(new PostgresPurge(fixture.Source, _clock), _clock, log));
        _clock.Advance(TimeSpan.FromMinutes(10));

        await database.ReadAsync(user, (d, t) => d.CountAsync(Kind, t), None);
        Assert.Equal(1, await fixture.RowsOfAsync(user));

        _clock.Advance(TimeSpan.FromHours(2));
        await database.ReadAsync(user, (d, t) => d.CountAsync(Kind, t), None);
        Assert.Equal(1, await fixture.RowsOfAsync(user));

        _clock.Advance(TimeSpan.FromHours(18));
        await database.WriteAsync(user, (d, t) => d.DeleteAsync("nothing", t), None);
        Assert.Equal(0, await fixture.RowsOfAsync(user));
        Assert.Empty(log.Lines);
    }

    [Fact]
    public async Task A_purge_that_fails_is_logged_without_its_text_and_the_call_still_answers()
    {
        var log = new ListLogger();
        await using var closed = PostgresConnections.Create(
            new PostgresOptions { ConnectionString = "Host=127.0.0.1;Port=1;Database=d;Username=u;Password=SECRET" });
        var database = new PostgresDatabase(
            fixture.Source, _clock, new PostgresDailyPurge(new PostgresPurge(closed, _clock), _clock, log));

        Assert.Equal(0, await database.ReadAsync("nobody", (d, t) => d.CountAsync(Kind, t), None));

        Assert.Equal("Expired documents could not be purged (RecipeStoreException, (null))", Assert.Single(log.Lines));

        // Not at every call from now on, but again after a while.
        await database.ReadAsync("nobody", (d, t) => d.CountAsync(Kind, t), None);
        Assert.Single(log.Lines);
        _clock.Advance(PostgresDailyPurge.NextTry);
        await database.ReadAsync("nobody", (d, t) => d.CountAsync(Kind, t), None);
        Assert.Equal(2, log.Lines.Count);
    }

    /// <summary>The line as it is written, and the exception too if one is passed on.</summary>
    private sealed class ListLogger : ILogger<PostgresDailyPurge>
    {
        public List<string> Lines { get; } = [];

        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Lines.Add(formatter(state, exception) + exception);
    }
}

using System.Net;
using RecipeVault.DataCopy;
using RecipeVault.DataCopy.CosmosDb;
using Xunit;
using static RecipeVault.DataCopyTests.MadeUpData;

namespace RecipeVault.DataCopyTests;

/// <summary>The pace and the retries. Needs no database: the clock is the test's.</summary>
public sealed class CosmosCallsTests
{
    private readonly SkippingClock _clock = new();
    private readonly FakeCosmos _cosmos;
    private readonly CosmosDocuments _documents;

    public CosmosCallsTests()
    {
        _cosmos = new FakeCosmos(_clock);
        _documents = new CosmosDocuments(_cosmos, _clock);
    }

    [Fact]
    public async Task Reading_and_writing_stay_under_400_request_units_a_second()
    {
        Fill(_cosmos);
        await ReadAllAsync();
        for (var i = 0; i < 60; i++)
        {
            await _documents.InsertAsync(Picture($"picture-{i}"), CancellationToken.None);
        }

        // From the start to the start of any call, what was paid for before it is spread out at the pace.
        var start = _cosmos.Calls[0].Start;
        var spent = 0.0;
        foreach (var call in _cosmos.Calls)
        {
            Assert.True(spent <= (400 * (call.Start - start).TotalSeconds) + 0.001, $"{spent} units in {call.Start - start}");
            spent += call.Charge;
        }

        Assert.True(spent > 20_000, $"Only {spent} units: too few to show a pace.");
    }

    [Fact]
    public async Task A_refused_call_is_made_again_after_the_time_Cosmos_DB_asks_for()
    {
        Fill(_cosmos);
        _cosmos.Refuse = call => call % 3 == 1 ? FakeCosmos.Refusal(HttpStatusCode.TooManyRequests, TimeSpan.FromSeconds(7)) : null;

        Assert.Equal(_cosmos.Documents.Count(), await ReadAllAsync());

        for (var i = 1; i + 1 < _cosmos.Calls.Count; i += 3)
        {
            Assert.True(_cosmos.Calls[i + 1].Start - _cosmos.Calls[i].Start >= TimeSpan.FromSeconds(7));
        }
    }

    [Fact]
    public async Task A_database_that_stays_busy_ends_the_run()
    {
        _cosmos.Refuse = _ => FakeCosmos.Refusal(HttpStatusCode.TooManyRequests);

        await Assert.ThrowsAsync<CopyException>(() => _documents.ListPartitionsAsync(CancellationToken.None));

        Assert.Equal(CosmosCalls.MaxThrottledAttempts, _cosmos.Calls.Count);
    }

    [Fact]
    public async Task A_refused_right_is_not_tried_again()
    {
        _cosmos.Refuse = _ => FakeCosmos.Refusal(HttpStatusCode.Forbidden);

        var error = await Assert.ThrowsAsync<CopyException>(() => _documents.InsertAsync(Picture("p"), CancellationToken.None));

        Assert.Contains("403", error.Message, StringComparison.Ordinal);
        Assert.Single(_cosmos.Calls);
    }

    [Fact]
    public async Task A_create_that_was_only_throttled_does_not_take_somebody_elses_document_for_its_own()
    {
        await _documents.InsertAsync(Picture("p"), CancellationToken.None);
        _cosmos.Refuse = call => call == 1 ? FakeCosmos.Refusal(HttpStatusCode.TooManyRequests) : null;

        await Assert.ThrowsAsync<CopyException>(() => _documents.InsertAsync(Picture("p"), CancellationToken.None));
    }

    private static CopyDocument Picture(string id) => new(
        Ann, id, DocumentKind.Named("photo"), $$"""{ "id": "{{id}}", "userId": "{{Ann}}", "docType": "photo" }""", Bytes(60_000, 1), "", null);

    private async Task<int> ReadAllAsync()
    {
        var read = 0;
        foreach (var partition in (await _documents.ListPartitionsAsync(CancellationToken.None)).Keys)
        {
            read += await _documents.ReadAsync(partition, CancellationToken.None).CountAsync();
        }

        return read;
    }
}

using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The local-file store's Idempotency-Key support: conditional key-record writes in the sidecar
/// file, expiry, and create-only recipe saves. Each test works in its own throwaway directory.
/// </summary>
public sealed class LocalFileIdempotencyTests : IDisposable
{
    private const string User = "local-idem-user";
    private static readonly CancellationToken None = CancellationToken.None;

    private readonly string _directory = Path.Combine(Path.GetTempPath(), "recipe-vault-idem-" + Guid.NewGuid().ToString("N"));
    private readonly FakeTimeProvider _clock = new(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero));

    private string DataFile => Path.Combine(_directory, ".data", "recipes.json");

    public void Dispose()
    {
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    private IdempotencyRecord Pending(string id = "idem-1") =>
        new(id, User, "create", "hash", IdempotencyRecord.Pending, _clock.GetUtcNow(), _clock.GetUtcNow());

    [Fact]
    public async Task Create_is_once_only_and_the_record_round_trips()
    {
        using var store = new LocalFileIdempotencyStore(DataFile, _clock);

        var version = await store.TryCreateAsync(Pending(), None);
        var second = await store.TryCreateAsync(Pending(), None);
        var read = await store.GetAsync(User, "idem-1", None);

        Assert.NotNull(version);
        Assert.Null(second);
        Assert.Equal(Pending(), read!.Record with { RecipeIds = null });
        Assert.Equal(version, read.Version);
        Assert.True(File.Exists(DataFile + ".idempotency.json"));
    }

    [Fact]
    public async Task Replace_and_release_are_compare_and_swap()
    {
        using var store = new LocalFileIdempotencyStore(DataFile, _clock);
        var version = (await store.TryCreateAsync(Pending(), None))!;
        var completed = Pending() with { Status = IdempotencyRecord.Completed, ResponseStatus = 201, RecipeIds = ["r-1"] };

        var replaced = await store.TryReplaceAsync(completed, version, None);
        var stale = await store.TryReplaceAsync(Pending(), version, None);
        await store.ReleaseAsync(User, "idem-1", version, None); // stale version: left alone

        Assert.NotNull(replaced);
        Assert.Null(stale);
        var read = (await store.GetAsync(User, "idem-1", None))!;
        Assert.Equal(["r-1"], read.Record.RecipeIds);

        await store.ReleaseAsync(User, "idem-1", read.Version, None);
        Assert.Null(await store.GetAsync(User, "idem-1", None));
    }

    [Fact]
    public async Task Records_past_retention_are_dropped_on_the_next_write()
    {
        using var store = new LocalFileIdempotencyStore(DataFile, _clock);
        await store.TryCreateAsync(Pending("idem-old"), None);
        _clock.Advance(IdempotencyRecord.Retention + TimeSpan.FromSeconds(1));

        await store.TryCreateAsync(Pending("idem-new"), None);

        Assert.Null(await store.GetAsync(User, "idem-old", None));
        Assert.NotNull(await store.GetAsync(User, "idem-new", None));
    }

    [Fact]
    public async Task Add_range_if_absent_writes_nothing_when_any_id_is_taken()
    {
        using var repository = new LocalFileRecipeRepository(DataFile);
        var first = await repository.AddRangeIfAbsentAsync(User, [InMemoryRecipeRepository.Sample(User, "r-1")], None);

        var again = await repository.AddRangeIfAbsentAsync(
            User,
            [InMemoryRecipeRepository.Sample(User, "r-2"), InMemoryRecipeRepository.Sample(User, "r-1")],
            None);

        Assert.NotNull(first);
        Assert.False(string.IsNullOrEmpty(Assert.Single(first).Version));
        Assert.Null(again);
        Assert.Equal(["r-1"], (await repository.GetManyAsync(User, ["r-1", "r-2"], None)).Select(r => r.Recipe.Id));
    }

    [Fact]
    public async Task The_keyed_service_over_the_local_file_saves_a_repeat_once()
    {
        using var repository = new LocalFileRecipeRepository(DataFile);
        using var store = new LocalFileIdempotencyStore(DataFile, _clock);
        var service = new IdempotentRecipeService(repository, store, _clock);
        var input = new Domain.Recipes.RecipeInput(Title: "Soup");

        var first = await service.CreateAsync(User, "0123456789abcdef", input, None);
        var repeat = await service.CreateAsync(User, "0123456789abcdef", input, None);

        Assert.False(first.Replayed);
        Assert.True(repeat.Replayed);
        Assert.Single((await repository.ListVersionedByUserAsync(User, None)).Recipes());
    }
}

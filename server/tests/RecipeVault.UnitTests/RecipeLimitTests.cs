using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The per-user recipe cap (<see cref="RecipeService.MaxRecipesPerUser"/>) on every path that adds
/// recipes: create, import, samples restore, and the keyed create and import. A write that would
/// go past it is refused whole and writes nothing; a replay of a completed keyed request is never
/// refused.
/// </summary>
public sealed class RecipeLimitTests
{
    private const string User = "u";
    private const string Key = "limit-key-aaaaaaaa";
    private static readonly CancellationToken None = CancellationToken.None;

    private readonly InMemoryRecipeRepository _repository = new();
    private readonly InMemoryIdempotencyStore _store = new();
    private readonly TestSampleRecipes _samples = new();
    private readonly FakeTimeProvider _clock = new(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero));
    private readonly RecipeService _service;
    private readonly IdempotentRecipeService _keyed;

    public RecipeLimitTests()
    {
        _service = new RecipeService(_repository, _samples, _clock);
        _keyed = new IdempotentRecipeService(_repository, _store, _clock);
    }

    /// <summary>Gives the user <paramref name="count"/> recipes (and another user plenty, which must not count).</summary>
    private void Fill(int count)
    {
        for (var i = 0; i < count; i++)
        {
            _repository.Add(InMemoryRecipeRepository.Sample(User, $"have-{i}"));
        }

        for (var i = 0; i < 50; i++)
        {
            _repository.Add(InMemoryRecipeRepository.Sample("someone-else", $"theirs-{i}"));
        }
    }

    private int Mine => _repository.All.Count(r => r.UserId == User);

    private static List<RecipeInput?> Inputs(int count) =>
        Enumerable.Range(1, count).Select(i => (RecipeInput?)new RecipeInput(Title: $"R{i}")).ToList();

    private static void AssertLimitReached<T>(RecipeResult<T> result)
    {
        Assert.Equal(RecipeResultStatus.LimitReached, result.Status);
        Assert.Equal("You can keep up to 1,000 recipes. Delete some before adding more.", result.Error);
    }

    [Fact]
    public void The_cap_is_one_thousand_and_the_message_says_so()
    {
        Assert.Equal(1000, RecipeService.MaxRecipesPerUser);
        Assert.Contains("1,000", RecipeLimit.LimitReachedMessage, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_create_up_to_the_cap_is_saved()
    {
        Fill(RecipeService.MaxRecipesPerUser - 1);

        var result = await _service.CreateAsync(User, new RecipeInput(Title: "Last one"), None);

        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        Assert.Equal(RecipeService.MaxRecipesPerUser, Mine);
    }

    [Fact]
    public async Task A_create_past_the_cap_is_refused_and_saves_nothing()
    {
        Fill(RecipeService.MaxRecipesPerUser);

        var result = await _service.CreateAsync(User, new RecipeInput(Title: "One too many"), None);

        AssertLimitReached(result);
        Assert.Equal(RecipeService.MaxRecipesPerUser, Mine);
        Assert.Equal(0, _repository.UpsertCount);
    }

    [Fact]
    public async Task An_import_that_fits_exactly_is_saved()
    {
        Fill(RecipeService.MaxRecipesPerUser - 10);

        var result = await _service.ImportAsync(User, Inputs(10), None);

        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        Assert.Equal(RecipeService.MaxRecipesPerUser, Mine);
    }

    [Fact]
    public async Task An_import_that_would_go_past_the_cap_is_refused_whole()
    {
        Fill(RecipeService.MaxRecipesPerUser - 9);

        var result = await _service.ImportAsync(User, Inputs(10), None);

        AssertLimitReached(result);
        Assert.Equal(RecipeService.MaxRecipesPerUser - 9, Mine);
        Assert.Equal(0, _repository.AddRangeCount);
    }

    [Fact]
    public async Task An_import_with_nothing_to_save_is_not_refused_at_the_cap()
    {
        Fill(RecipeService.MaxRecipesPerUser);

        var result = await _service.ImportAsync(User, [null, new RecipeInput(Title: " ")], None);

        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        Assert.Empty(result.Value!);
    }

    [Theory]
    [InlineData(SampleRestoreMode.Missing)]
    [InlineData(SampleRestoreMode.Reset)]
    public async Task A_restore_that_would_add_samples_past_the_cap_is_refused(SampleRestoreMode mode)
    {
        _samples.Originals = [InMemoryRecipeRepository.Sample(string.Empty, "seed-a"), InMemoryRecipeRepository.Sample(string.Empty, "seed-b")];
        Fill(RecipeService.MaxRecipesPerUser - 1);

        var result = await _service.RestoreSamplesAsync(User, mode, None);

        AssertLimitReached(result);
        Assert.Equal(RecipeService.MaxRecipesPerUser - 1, Mine);
        Assert.False(_repository.HasSamplesMarker(User));
    }

    [Fact]
    public async Task A_reset_that_only_overwrites_samples_the_user_has_is_not_refused_at_the_cap()
    {
        _samples.Originals = [InMemoryRecipeRepository.Sample(string.Empty, "seed-a")];
        Fill(RecipeService.MaxRecipesPerUser - 1);
        _repository.Add(InMemoryRecipeRepository.Sample(User, "seed-a", title: "My edit"));

        var result = await _service.RestoreSamplesAsync(User, SampleRestoreMode.Reset, None);

        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        Assert.Equal(RecipeService.MaxRecipesPerUser, Mine);
        Assert.Equal("Toast", _repository.All.Single(r => r.Id == "seed-a").Title);
    }

    [Fact]
    public async Task A_keyed_create_past_the_cap_is_refused_and_releases_the_key()
    {
        Fill(RecipeService.MaxRecipesPerUser);

        var refused = await _keyed.CreateAsync(User, Key, new RecipeInput(Title: "Soup"), None);

        AssertLimitReached(refused.Result);
        Assert.False(refused.Replayed);
        Assert.Empty(_store.All);
        Assert.Equal(0, _repository.AddRangeIfAbsentCount);

        // With room made, the same key goes through.
        _repository.Remove(User, "have-0");
        var retried = await _keyed.CreateAsync(User, Key, new RecipeInput(Title: "Soup"), None);
        Assert.Equal(RecipeResultStatus.Ok, retried.Result.Status);
    }

    [Fact]
    public async Task A_keyed_import_past_the_cap_is_refused_whole()
    {
        Fill(RecipeService.MaxRecipesPerUser - 1);

        var refused = await _keyed.ImportAsync(User, Key, Inputs(2), None);

        AssertLimitReached(refused.Result);
        Assert.Equal(RecipeService.MaxRecipesPerUser - 1, Mine);
        Assert.Empty(_store.All);
    }

    [Fact]
    public async Task A_replay_of_a_completed_keyed_create_is_not_refused_at_the_cap()
    {
        Fill(RecipeService.MaxRecipesPerUser - 1);
        var first = await _keyed.CreateAsync(User, Key, new RecipeInput(Title: "Soup"), None);
        Assert.Equal(RecipeService.MaxRecipesPerUser, Mine);

        var replay = await _keyed.CreateAsync(User, Key, new RecipeInput(Title: "Soup"), None);

        Assert.True(replay.Replayed);
        Assert.Equal(RecipeResultStatus.Ok, replay.Result.Status);
        Assert.Equal(first.Result.Value!.Id, replay.Result.Value!.Id);
        Assert.Equal(first.Result.Version, replay.Result.Version);
    }

    [Fact]
    public async Task A_replay_of_a_completed_keyed_import_is_not_refused_at_the_cap()
    {
        Fill(RecipeService.MaxRecipesPerUser - 2);
        var first = await _keyed.ImportAsync(User, Key, Inputs(2), None);
        Assert.Equal(RecipeService.MaxRecipesPerUser, Mine);

        var replay = await _keyed.ImportAsync(User, Key, Inputs(2), None);

        Assert.True(replay.Replayed);
        Assert.Equal(RecipeResultStatus.Ok, replay.Result.Status);
        Assert.Equal(first.Result.Value!.Select(r => r.Id), replay.Result.Value!.Select(r => r.Id));
        Assert.Equal(first.Result.Versions, replay.Result.Versions);
    }

    [Fact]
    public async Task A_keyed_import_whose_earlier_attempt_saved_but_did_not_complete_replays_at_the_cap()
    {
        Fill(RecipeService.MaxRecipesPerUser - 2);
        var first = await _keyed.ImportAsync(User, Key, Inputs(2), None);

        // The first attempt's record is lost (as if it died before completing it), but its
        // recipes were saved; the user is now at the cap because of them.
        foreach (var record in _store.All)
        {
            _store.Put(record with { Status = IdempotencyRecord.Pending, UpdatedAt = _clock.GetUtcNow() - IdempotencyRecord.InProgressTimeout - TimeSpan.FromSeconds(1) });
        }

        var retry = await _keyed.ImportAsync(User, Key, Inputs(2), None);

        Assert.Equal(RecipeResultStatus.Ok, retry.Result.Status);
        Assert.True(retry.Replayed);
        Assert.Equal(first.Result.Value!.Select(r => r.Id), retry.Result.Value!.Select(r => r.Id));
        Assert.Equal(RecipeService.MaxRecipesPerUser, Mine);
    }
}

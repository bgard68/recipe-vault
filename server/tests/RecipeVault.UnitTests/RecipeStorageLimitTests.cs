using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Samples;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The per-user limit on the total size of the recipes (<see cref="RecipeStorageLimit"/>) on every
/// path that writes them: create, update, import, samples restore, and the keyed create and import.
/// </summary>
public sealed class RecipeStorageLimitTests
{
    private const string User = "u";
    private const string Key = "storage-key-aaaaaaaa";
    private const int LargeNotes = 50_000;
    private static readonly CancellationToken None = CancellationToken.None;

    private readonly InMemoryRecipeRepository _repository = new();
    private readonly InMemoryIdempotencyStore _store = new();
    private readonly TestSampleRecipes _samples = new();
    private readonly FakeTimeProvider _clock = new(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero));
    private readonly RecipeService _service;
    private readonly IdempotentRecipeService _keyed;
    private int _lists;

    public RecipeStorageLimitTests()
    {
        _service = new RecipeService(_repository, _samples, _clock);
        _keyed = new IdempotentRecipeService(_repository, _store, _clock);
        _repository.BeforeList = _ =>
        {
            Interlocked.Increment(ref _lists);
            return Task.CompletedTask;
        };
    }

    private static readonly RecipeInput Large = new(Title: "Large", Notes: new string('n', LargeNotes));

    /// <summary>What <see cref="Large"/> takes once saved: ids and timestamps always have the same length.</summary>
    private long LargeSize => RecipeStorageLimit.SizeOf(
        RecipeDrafts.ForCreate(Large, User, () => Guid.NewGuid().ToString(), _clock.GetUtcNow()).Value!);

    private long Held => _repository.All.Where(r => r.UserId == User).Sum(RecipeStorageLimit.SizeOf);

    /// <summary>Gives the user one recipe that takes exactly <paramref name="bytes"/>.</summary>
    private void Fill(long bytes, string id = "filler", string user = User)
    {
        var empty = InMemoryRecipeRepository.Sample(user, id);
        _repository.Add(empty with { Notes = new string('x', (int)(bytes - RecipeStorageLimit.SizeOf(empty))) });
    }

    private void FillLeaving(long room) => Fill(RecipeStorageLimit.MaxBytesPerUser - room);

    private static void AssertRefused<T>(RecipeResult<T> result)
    {
        Assert.Equal(RecipeResultStatus.LimitReached, result.Status);
        Assert.Equal("You can keep up to 20 MB of recipes. Delete some or shorten the longest ones, then try again.", result.Error);
    }

    [Fact]
    public void The_size_is_what_the_stores_write()
    {
        var plain = InMemoryRecipeRepository.Sample(User, "r-1");
        var rich = plain with { Title = "Crème <brûlée> & 抹茶 +1", ImageUrl = "https://example.com/a.jpg", Notes = "\"quoted\"\n" };

        Assert.Equal(RecipeBatchLimit.SerializedBytes([plain]), RecipeStorageLimit.SizeOf(plain));
        Assert.Equal(RecipeBatchLimit.SerializedBytes([rich]), RecipeStorageLimit.SizeOf(rich));
    }

    [Fact]
    public void A_thousand_recipes_seven_times_the_size_of_the_largest_sample_fit()
    {
        var largest = new SampleRecipeCatalog().ForUser(Guid.NewGuid().ToString()).Max(RecipeStorageLimit.SizeOf);

        Assert.Equal(20_000_000, RecipeStorageLimit.MaxBytesPerUser);
        Assert.InRange(largest * 7, 1, RecipeStorageLimit.UncheckedRecipeBytes);
        Assert.True((long)RecipeStorageLimit.UncheckedRecipeBytes * RecipeService.MaxRecipesPerUser <= RecipeStorageLimit.MaxBytesPerUser);
    }

    [Theory]
    [InlineData(1, true)]
    [InlineData(0, true)]
    [InlineData(-1, false)]
    public async Task A_create_is_saved_up_to_the_limit_and_refused_past_it(int spare, bool saved)
    {
        FillLeaving(LargeSize + spare);

        var result = await _service.CreateAsync(User, Large, None);

        if (saved)
        {
            Assert.Equal(RecipeResultStatus.Ok, result.Status);
            Assert.Equal(RecipeStorageLimit.MaxBytesPerUser - spare, Held);
        }
        else
        {
            AssertRefused(result);
            Assert.Equal(0, _repository.UpsertCount);
        }
    }

    [Fact]
    public async Task An_ordinary_save_never_adds_up_the_sizes_and_is_not_refused_when_the_space_is_used_up()
    {
        FillLeaving(0);
        _repository.Add(InMemoryRecipeRepository.Sample(User, "small"));

        var created = await _service.CreateAsync(User, new RecipeInput(Title: "Soup"), None);
        var updated = await _service.UpdateAsync(User, "small", new RecipeInput(Notes: "A little more."), None);
        var imported = await _service.ImportAsync(User, [new RecipeInput(Title: "A"), new RecipeInput(Title: "B")], None);

        Assert.Equal(RecipeResultStatus.Ok, created.Status);
        Assert.Equal(RecipeResultStatus.Ok, updated.Status);
        Assert.Equal(RecipeResultStatus.Ok, imported.Status);
        Assert.Equal(0, _lists);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task An_update_that_grows_past_the_limit_is_refused_and_one_that_fits_is_saved(bool ifMatch)
    {
        Fill(LargeSize, "mine");
        FillLeaving(LargeSize + 100);
        var notes = (await _repository.GetForUpdateAsync(User, "mine", None))!.Recipe.Notes;

        AssertRefused(await UpdateAsync("mine", new RecipeInput(Notes: notes + new string('n', 101)), ifMatch));
        Assert.Equal(0, _repository.ReplaceCount);

        var fits = await UpdateAsync("mine", new RecipeInput(Notes: notes + new string('n', 100)), ifMatch);
        Assert.Equal(RecipeResultStatus.Ok, fits.Status);
        Assert.Equal(RecipeStorageLimit.MaxBytesPerUser, Held);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Over_the_limit_a_recipe_can_be_shortened_and_unfavorited_but_not_lengthened(bool ifMatch)
    {
        FillLeaving(0);
        _repository.Add(InMemoryRecipeRepository.Sample(User, "mine") with { Favorite = true, Notes = new string('n', LargeNotes) });

        Assert.Equal(RecipeResultStatus.Ok, (await UpdateAsync("mine", new RecipeInput(Favorite: false), ifMatch)).Status);
        Assert.Equal(RecipeResultStatus.Ok, (await UpdateAsync("mine", new RecipeInput(Rating: 5), ifMatch)).Status);
        Assert.Equal(RecipeResultStatus.Ok, (await UpdateAsync("mine", new RecipeInput(Category: "Side"), ifMatch)).Status);
        Assert.Equal(RecipeResultStatus.Ok, (await UpdateAsync("mine", new RecipeInput(Category: "Breakfast", Difficulty: "Medium", PrepTime: 1440, CookTime: 2880, Servings: 100), ifMatch)).Status);
        Assert.Equal(RecipeResultStatus.Ok, (await UpdateAsync("mine", new RecipeInput(Notes: new string('n', LargeNotes - 1)), ifMatch)).Status);
        Assert.Equal(0, _lists);
        AssertRefused(await UpdateAsync("mine", new RecipeInput(Notes: new string('n', LargeNotes)), ifMatch));
    }

    private async Task<RecipeResult<Recipe>> UpdateAsync(string id, RecipeInput input, bool ifMatch) =>
        ifMatch
            ? await _service.UpdateIfMatchAsync(User, id, input, (await _repository.GetForUpdateAsync(User, id, None))!.Version, None)
            : await _service.UpdateAsync(User, id, input, None);

    [Fact]
    public async Task An_import_that_crosses_the_limit_part_way_is_refused_whole()
    {
        FillLeaving(LargeSize + 5_000);

        AssertRefused(await _service.ImportAsync(User, [new RecipeInput(Title: "Small"), Large, Large], None));
        Assert.Equal(0, _repository.AddRangeCount);

        Assert.Equal(RecipeResultStatus.Ok, (await _service.ImportAsync(User, [new RecipeInput(Title: "Small"), Large], None)).Status);
    }

    [Theory]
    [InlineData(SampleRestoreMode.Missing)]
    [InlineData(SampleRestoreMode.Reset)]
    public async Task A_samples_restore_past_the_limit_is_refused(SampleRestoreMode mode)
    {
        _samples.Originals = [InMemoryRecipeRepository.Sample(string.Empty, "seed-a") with { Notes = new string('n', LargeNotes) }];
        FillLeaving(LargeNotes);

        AssertRefused(await _service.RestoreSamplesAsync(User, mode, None));
        Assert.False(_repository.HasSamplesMarker(User));
    }

    [Fact]
    public async Task A_reset_counts_the_sample_it_overwrites_only_at_its_new_size()
    {
        var sample = InMemoryRecipeRepository.Sample(string.Empty, "seed-a") with { Notes = new string('n', LargeNotes) };
        _samples.Originals = [sample];
        _repository.Add(sample with { UserId = User });
        FillLeaving(Held);

        Assert.Equal(RecipeResultStatus.Ok, (await _service.RestoreSamplesAsync(User, SampleRestoreMode.Reset, None)).Status);
    }

    [Fact]
    public async Task A_refused_keyed_create_releases_its_key_for_when_there_is_room()
    {
        FillLeaving(LargeSize - 1);

        AssertRefused((await _keyed.CreateAsync(User, Key, Large, None)).Result);
        Assert.Empty(_store.All);

        _repository.Remove(User, "filler");
        var retried = await _keyed.CreateAsync(User, Key, Large, None);
        Assert.Equal(RecipeResultStatus.Ok, retried.Result.Status);
        Assert.False(retried.Replayed);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_repeated_keyed_import_replays_although_the_space_is_used_up_since(bool completed)
    {
        var first = await _keyed.ImportAsync(User, Key, [Large, Large], None);
        FillLeaving(LargeSize);
        if (!completed)
        {
            // As if the first attempt had saved its recipes and died before completing the key.
            var record = Assert.Single(_store.All);
            _store.Put(record with
            {
                Status = IdempotencyRecord.Pending,
                UpdatedAt = _clock.GetUtcNow() - IdempotencyRecord.InProgressTimeout - TimeSpan.FromSeconds(1),
            });
        }

        var repeat = await _keyed.ImportAsync(User, Key, [Large, Large], None);

        Assert.True(repeat.Replayed);
        Assert.Equal(RecipeResultStatus.Ok, repeat.Result.Status);
        Assert.Equal(first.Result.Value!.Select(r => r.Id), repeat.Result.Value!.Select(r => r.Id));
        Assert.Equal(3, _repository.All.Count);
    }

    [Fact]
    public async Task One_users_recipes_take_nothing_from_anothers_space()
    {
        FillLeaving(0);
        Fill(RecipeStorageLimit.MaxBytesPerUser, user: "other");
        _repository.Remove(User, "filler");

        Assert.Equal(RecipeResultStatus.Ok, (await _service.CreateAsync(User, Large, None)).Status);
        Assert.Equal(RecipeResultStatus.LimitReached, (await _service.CreateAsync("other", Large, None)).Status);
    }

    /// <summary>The soft edge: creates that all looked before any of them wrote go over by what they save, once.</summary>
    [Fact]
    public async Task Creates_at_the_same_moment_go_over_by_no_more_than_they_save()
    {
        const int Together = 4;
        FillLeaving(LargeSize);
        var allLooking = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _repository.BeforeList = _ =>
        {
            if (Interlocked.Increment(ref _lists) == Together)
            {
                allLooking.SetResult();
            }

            return allLooking.Task;
        };

        var results = await Task.WhenAll(Enumerable.Range(0, Together).Select(_ => _service.CreateAsync(User, Large, None)))
            .WaitAsync(TimeSpan.FromSeconds(30));

        Assert.InRange(Held, 0, RecipeStorageLimit.MaxBytesPerUser + ((Together - 1) * LargeSize));
        Assert.Contains(results, r => r.Status == RecipeResultStatus.Ok);
        AssertRefused(await _service.CreateAsync(User, Large, None));
    }
}

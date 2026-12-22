using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// Keyed create and import: a repeat never saves a second copy and answers with the first result;
/// the key reused with another body is refused; a running first attempt answers 409; a dead one
/// is taken over and finished.
/// </summary>
public sealed class IdempotentRecipeServiceTests
{
    private const string User = "u";
    private const string Key = "test-key-aaaaaaaa";
    private static readonly CancellationToken None = CancellationToken.None;

    private readonly InMemoryRecipeRepository _repository = new();
    private readonly InMemoryIdempotencyStore _store = new();
    private readonly FakeTimeProvider _clock = new(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero));
    private readonly IdempotentRecipeService _service;

    public IdempotentRecipeServiceTests() => _service = new IdempotentRecipeService(_repository, _store, _clock);

    private static RecipeInput Soup => new(Title: "Soup", Ingredients: [new IngredientInput(null, "1", "l", "stock")]);

    [Fact]
    public async Task First_create_saves_once_and_completes_the_record()
    {
        var outcome = await _service.CreateAsync(User, Key, Soup, None);

        Assert.False(outcome.Replayed);
        Assert.Equal(RecipeResultStatus.Ok, outcome.Result.Status);
        Assert.NotNull(outcome.Result.Version);
        var saved = Assert.Single(_repository.All);
        Assert.Equal(saved.Id, outcome.Result.Value!.Id);

        var record = Assert.Single(_store.All);
        Assert.Equal(IdempotencyKey.RecordId(User, IdempotentOperation.Create, Key), record.Id);
        Assert.Equal(IdempotencyRecord.Completed, record.Status);
        Assert.Equal("create", record.Operation);
        Assert.Equal(IdempotentRecipeService.CreatedStatus, record.ResponseStatus);
        Assert.Equal([saved.Id], record.RecipeIds);
    }

    [Fact]
    public async Task A_client_that_hangs_up_after_the_save_still_gets_a_replay_on_retry()
    {
        using var hangUp = new CancellationTokenSource();
        _repository.AfterAddRangeIfAbsent = hangUp.Cancel;

        var first = await _service.CreateAsync(User, Key, Soup, hangUp.Token);
        _repository.AfterAddRangeIfAbsent = null;

        Assert.Equal(IdempotencyRecord.Completed, Assert.Single(_store.All).Status);

        var retry = await _service.CreateAsync(User, Key, Soup, None);
        Assert.True(retry.Replayed);
        Assert.Equal(first.Result.Value!.Id, retry.Result.Value!.Id);
        Assert.Single(_repository.All);
    }

    private static RecipeStoreException StoreFailure(RecipeStoreFailureKind kind) =>
        new(kind, TimeSpan.FromSeconds(1), "activity-1", new IOException("Simulated store failure."));

    [Theory]
    [InlineData(RecipeStoreFailureKind.Throttled)]
    [InlineData(RecipeStoreFailureKind.Unavailable)]
    public async Task A_create_already_saved_is_answered_even_if_the_key_cannot_be_completed(RecipeStoreFailureKind kind)
    {
        _store.FailCompleteWith = StoreFailure(kind);

        var outcome = await _service.CreateAsync(User, Key, Soup, None);

        Assert.True(outcome.KeyLeftPending);
        Assert.False(outcome.Replayed);
        Assert.Equal(RecipeResultStatus.Ok, outcome.Result.Status);
        Assert.Equal(Assert.Single(_repository.All).Id, outcome.Result.Value!.Id);
        Assert.Equal(IdempotencyRecord.Pending, Assert.Single(_store.All).Status);
        Assert.Equal(0, _store.ReleaseCount);

        // Once the pending record times out, a repeat takes it over and replays; still one recipe.
        _store.FailCompleteWith = null;
        _clock.Advance(IdempotencyRecord.InProgressTimeout + TimeSpan.FromSeconds(1));
        var repeat = await _service.CreateAsync(User, Key, Soup, None);
        Assert.True(repeat.Replayed);
        Assert.False(repeat.KeyLeftPending);
        Assert.Equal(outcome.Result.Value.Id, repeat.Result.Value!.Id);
        Assert.Single(_repository.All);
    }

    [Fact]
    public async Task An_import_already_saved_is_answered_even_if_the_key_cannot_be_completed()
    {
        _store.FailCompleteWith = StoreFailure(RecipeStoreFailureKind.Throttled);

        var outcome = await _service.ImportAsync(User, Key, [Soup, new RecipeInput(Title: "Stew")], None);

        Assert.True(outcome.KeyLeftPending);
        Assert.Equal(2, outcome.Result.Value!.Count);
        Assert.Equal(2, _repository.All.Count);
    }

    [Fact]
    public async Task A_replay_of_an_earlier_attempts_save_also_survives_a_failed_completion()
    {
        var hash = IdempotencyKey.RequestHash(Soup);
        var derivedId = IdempotencyKey.IdSequence(User, IdempotentOperation.Create, Key, hash)();
        _repository.Add(InMemoryRecipeRepository.Sample(User, derivedId, title: "Soup"));
        PutPending(IdempotentOperation.Create, hash, age: TimeSpan.FromMinutes(5));
        _store.FailCompleteWith = StoreFailure(RecipeStoreFailureKind.Unavailable);

        var outcome = await _service.CreateAsync(User, Key, Soup, None);

        Assert.True(outcome.Replayed);
        Assert.True(outcome.KeyLeftPending);
        Assert.Equal(derivedId, outcome.Result.Value!.Id);
    }

    [Fact]
    public async Task Any_other_failure_to_complete_the_key_still_propagates()
    {
        var bug = new InvalidOperationException("not the store's state");
        _store.FailCompleteWith = bug;

        Assert.Same(bug, await Assert.ThrowsAsync<InvalidOperationException>(() => _service.CreateAsync(User, Key, Soup, None)));
    }

    [Fact]
    public async Task A_completed_key_is_not_reported_as_left_pending()
    {
        Assert.False((await _service.CreateAsync(User, Key, Soup, None)).KeyLeftPending);
    }

    [Fact]
    public async Task A_repeat_replays_the_first_recipe_and_saves_nothing_more()
    {
        var first = await _service.CreateAsync(User, Key, Soup, None);

        _clock.Advance(TimeSpan.FromSeconds(5));
        var repeat = await _service.CreateAsync(User, Key, Soup, None);

        Assert.True(repeat.Replayed);
        Assert.Equal(RecipeResultStatus.Ok, repeat.Result.Status);
        Assert.Equal(first.Result.Value!.Id, repeat.Result.Value!.Id);
        Assert.Equal(first.Result.Version, repeat.Result.Version);
        Assert.Single(_repository.All);
        Assert.Equal(1, _repository.AddRangeIfAbsentCount);
    }

    [Fact]
    public async Task The_same_key_with_another_body_is_refused_and_writes_nothing()
    {
        await _service.CreateAsync(User, Key, Soup, None);

        var other = await _service.CreateAsync(User, Key, new RecipeInput(Title: "Stew"), None);

        Assert.False(other.Replayed);
        Assert.Equal(RecipeResultStatus.KeyReused, other.Result.Status);
        Assert.Equal(IdempotentRecipeService.KeyReusedMessage, other.Result.Error);
        Assert.Equal("Soup", Assert.Single(_repository.All).Title);
    }

    [Fact]
    public async Task A_repeat_while_the_first_attempt_runs_is_409_and_writes_nothing()
    {
        PutPending(IdempotentOperation.Create, IdempotencyKey.RequestHash(Soup), age: TimeSpan.FromSeconds(10));

        var outcome = await _service.CreateAsync(User, Key, Soup, None);

        Assert.Equal(RecipeResultStatus.Conflict, outcome.Result.Status);
        Assert.Equal(IdempotentRecipeService.InProgressMessage, outcome.Result.Error);
        Assert.Empty(_repository.All);
        Assert.Equal(IdempotencyRecord.Pending, Assert.Single(_store.All).Status);
    }

    [Fact]
    public async Task A_pending_record_past_the_in_progress_window_is_taken_over_and_finished()
    {
        PutPending(IdempotentOperation.Create, IdempotencyKey.RequestHash(Soup), age: IdempotencyRecord.InProgressTimeout + TimeSpan.FromSeconds(1));

        var outcome = await _service.CreateAsync(User, Key, Soup, None);

        Assert.Equal(RecipeResultStatus.Ok, outcome.Result.Status);
        Assert.Single(_repository.All);
        Assert.Equal(IdempotencyRecord.Completed, Assert.Single(_store.All).Status);
    }

    [Fact]
    public async Task Resuming_after_the_first_attempt_saved_but_died_replays_without_a_copy()
    {
        // The first attempt saved the recipe at its derived id, then died before completing the record.
        var hash = IdempotencyKey.RequestHash(Soup);
        var derivedId = IdempotencyKey.IdSequence(User, IdempotentOperation.Create, Key, hash)();
        _repository.Add(InMemoryRecipeRepository.Sample(User, derivedId, title: "Soup"));
        PutPending(IdempotentOperation.Create, hash, age: TimeSpan.FromMinutes(5));

        var outcome = await _service.CreateAsync(User, Key, Soup, None);

        Assert.True(outcome.Replayed);
        Assert.Equal(derivedId, outcome.Result.Value!.Id);
        Assert.Single(_repository.All);
        var record = Assert.Single(_store.All);
        Assert.Equal(IdempotencyRecord.Completed, record.Status);
        Assert.Equal([derivedId], record.RecipeIds);
    }

    [Fact]
    public async Task A_failed_save_releases_the_key_and_rethrows_so_a_retry_runs_at_once()
    {
        var failure = new IOException("Simulated store failure.");
        _repository.FailAddRangeIfAbsentWith = failure;

        var thrown = await Assert.ThrowsAsync<IOException>(() => _service.CreateAsync(User, Key, Soup, None));

        Assert.Same(failure, thrown);
        Assert.Empty(_store.All);
        Assert.Equal(1, _store.ReleaseCount);

        _repository.FailAddRangeIfAbsentWith = null;
        var retry = await _service.CreateAsync(User, Key, Soup, None);
        Assert.Equal(RecipeResultStatus.Ok, retry.Result.Status);
        Assert.False(retry.Replayed);
        Assert.Single(_repository.All);
    }

    [Fact]
    public async Task Invalid_input_writes_no_recipe_and_no_record()
    {
        var outcome = await _service.CreateAsync(User, Key, new RecipeInput(Title: " "), None);

        Assert.Equal(RecipeResultStatus.Invalid, outcome.Result.Status);
        Assert.Empty(_repository.All);
        Assert.Empty(_store.All);
    }

    [Fact]
    public async Task Different_users_and_operations_with_the_same_key_do_not_meet()
    {
        await _service.CreateAsync("user-a", Key, Soup, None);
        var otherUser = await _service.CreateAsync("user-b", Key, Soup, None);
        var import = await _service.ImportAsync("user-a", Key, [Soup], None);

        Assert.False(otherUser.Replayed);
        Assert.False(import.Replayed);
        Assert.Equal(3, _repository.All.Count);
        Assert.Equal(3, _store.All.Count);
    }

    [Fact]
    public async Task A_replayed_create_of_a_recipe_deleted_since_is_not_found()
    {
        var first = await _service.CreateAsync(User, Key, Soup, None);
        _repository.Remove(User, first.Result.Value!.Id);

        var repeat = await _service.CreateAsync(User, Key, Soup, None);

        Assert.True(repeat.Replayed);
        Assert.Equal(RecipeResultStatus.NotFound, repeat.Result.Status);
        Assert.Empty(_repository.All);
    }

    [Fact]
    public async Task After_the_record_expires_the_same_request_still_saves_no_copy()
    {
        await _service.CreateAsync(User, Key, Soup, None);
        _clock.Advance(IdempotencyRecord.Retention + TimeSpan.FromMinutes(1));

        var repeat = await _service.CreateAsync(User, Key, Soup, None);

        Assert.True(repeat.Replayed);
        Assert.Single(_repository.All);
    }

    [Fact]
    public async Task After_the_record_expires_the_key_with_another_body_makes_a_new_recipe()
    {
        await _service.CreateAsync(User, Key, Soup, None);
        _clock.Advance(IdempotencyRecord.Retention + TimeSpan.FromMinutes(1));

        var other = await _service.CreateAsync(User, Key, new RecipeInput(Title: "Stew"), None);

        Assert.False(other.Replayed);
        Assert.Equal(RecipeResultStatus.Ok, other.Result.Status);
        Assert.Equal(["Soup", "Stew"], _repository.All.Select(r => r.Title).Order());
    }

    [Fact]
    public async Task A_repeated_import_replays_the_same_recipes_and_saves_nothing_more()
    {
        RecipeInput?[] inputs = [Soup, null, new RecipeInput(Title: "Stew")];

        var first = await _service.ImportAsync(User, Key, inputs, None);
        var repeat = await _service.ImportAsync(User, Key, inputs, None);

        Assert.False(first.Replayed);
        Assert.True(repeat.Replayed);
        Assert.Equal(first.Result.Value!.Select(r => r.Id), repeat.Result.Value!.Select(r => r.Id));
        Assert.Equal(2, _repository.All.Count);
        Assert.Equal(1, _repository.AddRangeIfAbsentCount);
        var record = Assert.Single(_store.All);
        Assert.Equal("import", record.Operation);
        Assert.Equal(first.Result.Value!.Select(r => r.Id), record.RecipeIds);
    }

    [Fact]
    public async Task A_replayed_import_returns_the_recipes_as_they_are_now()
    {
        var first = await _service.ImportAsync(User, Key, [Soup, new RecipeInput(Title: "Stew")], None);
        _repository.Remove(User, first.Result.Value![0].Id);

        var repeat = await _service.ImportAsync(User, Key, [Soup, new RecipeInput(Title: "Stew")], None);

        Assert.True(repeat.Replayed);
        Assert.Equal("Stew", Assert.Single(repeat.Result.Value!).Title);
        Assert.Single(_repository.All);
    }

    [Fact]
    public async Task An_import_with_an_invalid_entry_writes_nothing_and_no_record()
    {
        var outcome = await _service.ImportAsync(User, Key, [Soup, new RecipeInput(Title: "Bad", ImageUrl: "javascript:x")], None);

        Assert.Equal(RecipeResultStatus.Invalid, outcome.Result.Status);
        Assert.Empty(_repository.All);
        Assert.Empty(_store.All);
    }

    [Fact]
    public async Task A_record_released_between_create_and_read_is_claimed_on_the_next_round()
    {
        // Another attempt holds the key when this one tries to create the record, and releases it
        // (its save failed) before this one reads it.
        var recordId = IdempotencyKey.RecordId(User, IdempotentOperation.Create, Key);
        PutPending(IdempotentOperation.Create, IdempotencyKey.RequestHash(Soup), age: TimeSpan.Zero);
        var version = (await _store.GetAsync(User, recordId, None))!.Version;
        var released = false;
        _store.BeforeGet = () =>
        {
            if (!released)
            {
                released = true;
                _store.ReleaseAsync(User, recordId, version, None).GetAwaiter().GetResult();
            }
        };

        var outcome = await _service.CreateAsync(User, Key, Soup, None);

        Assert.Equal(RecipeResultStatus.Ok, outcome.Result.Status);
        Assert.False(outcome.Replayed);
        Assert.Single(_repository.All);
    }

    [Fact]
    public async Task A_bad_key_is_refused_before_anything_is_touched()
    {
        await Assert.ThrowsAsync<ArgumentException>(() => _service.CreateAsync(User, "short", Soup, None));

        Assert.Empty(_store.All);
        Assert.Empty(_repository.All);
    }

    private void PutPending(IdempotentOperation operation, string requestHash, TimeSpan age)
    {
        var at = _clock.GetUtcNow() - age;
        _store.Put(new IdempotencyRecord(
            IdempotencyKey.RecordId(User, operation, Key),
            User,
            IdempotencyKey.OperationName(operation),
            requestHash,
            IdempotencyRecord.Pending,
            at,
            at));
    }
}

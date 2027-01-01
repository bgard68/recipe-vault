using RecipeVault.Application.Account;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>The in-memory fake against <see cref="DeletedRecipeStoreContract"/>.</summary>
public sealed class InMemoryDeletedRecipeStoreContractTests : DeletedRecipeStoreContract
{
    public InMemoryDeletedRecipeStoreContractTests()
    {
        Photos = new InMemoryRecipePhotoStore(Recipes);
        Deleted = new InMemoryDeletedRecipeStore(Recipes, Photos);
    }

    protected override IRecipeRepository Recipes { get; } = new InMemoryRecipeRepository();

    protected override IRecipePhotoStore Photos { get; }

    protected override IDeletedRecipeStore Deleted { get; }
}

/// <summary>
/// Deleting a recipe so that it can be put back, and what can be done with it then. The recipe <c>r-1</c> of
/// <c>user-1</c> is stored at the start.
/// </summary>
public sealed class DeletedRecipeServiceTests : PublishingTestBase
{
    private const string Other = "user-2";

    private readonly InMemoryRecipePhotoStore _pictures;
    private readonly InMemoryDeletedRecipeStore _deleted;
    private readonly RecipePhotoService _ownPhotos;
    private readonly DeletedRecipeService _keeping;
    private bool _on = true;

    public DeletedRecipeServiceTests()
    {
        // The base class keeps its picture store to itself, and here all services must share one.
        _pictures = new InMemoryRecipePhotoStore(_recipes);
        _ownPhotos = new RecipePhotoService(_recipes, _pictures, _clock);
        _deleted = new InMemoryDeletedRecipeStore(_recipes, _pictures);
        var forGood = new PublishedRecipeRemovalService(
            new RecipeRemovalService(_deletion, _restore, _userData, _ownPhotos), _ownPhotos, _unpublishing);
        _keeping = new DeletedRecipeService(
            _deleted, _recipes, _sharing, _ownPhotos, _pictures, _unpublishing, forGood, _clock, () => _on);
    }

    public static TheoryData<string?> MalformedIds =>
    [
        null,
        "",
        "deleted-",
        "r-1",
        new string('a', 64),
        "deleted-" + new string('a', 63),
        "deleted-" + new string('a', 65),
        "deleted-" + new string('A', 64),
        "deleted-" + new string('g', 64),
        "deleted-" + new string('a', 64) + "\n",
        "\ndeleted-" + new string('a', 64),
        "DELETED-" + new string('a', 64),
        "deleted-" + new string('a', 64) + "-body",
        "deleted-" + new string('\u0661', 64),
        "deleted-../" + new string('a', 61),
        "deleted-" + new string('a', 32) + "\0" + new string('a', 31),
    ];

    private static RecipeStoreException StoreFailure(RecipeStoreFailureKind kind = RecipeStoreFailureKind.Unavailable) =>
        new(kind, TimeSpan.FromSeconds(2), activityId: null, new TimeoutException("Simulated."));

    private async Task<string> DeleteAsync(string id = Id, string userId = Me)
    {
        var result = await _keeping.DeleteAsync(userId, id, expectedVersion: null, mustBeKept: true, None);
        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        return result.Value!.DeletedId!;
    }

    private Task<RestoreResult> RestoreAsync(string deletedId) => _keeping.RestoreAsync(Me, deletedId, None);

    private async Task<Recipe> AddPictureAsync(int number = 1, string id = Id)
    {
        var saved = await _ownPhotos.SaveAsync(Me, id, TestJpeg.Photo(number), None);
        Assert.Equal(RecipeResultStatus.Ok, saved.Status);
        return saved.Value!;
    }

    private async Task<IReadOnlyList<string>> KeptTitlesAsync() =>
        (await _keeping.ListAsync(Me, None)).Recipes.Select(r => r.Recipe.Title).ToList();

    /// <summary>As an older version could store it: larger than one step can keep.</summary>
    private static Recipe TooLarge => InMemoryRecipeRepository.Sample(Me, Id) with { Notes = new string('n', 1_900_000) };

    private void AddMany(int count)
    {
        for (var i = 0; i < count; i++)
        {
            _recipes.Add(InMemoryRecipeRepository.Sample(Me, $"many-{i}"));
        }
    }

    private void AssertNothingPublicOrShared()
    {
        AssertNothingLeft();
        Assert.Empty(_store.All);
    }

    /// <summary>Makes the nth call of any store fail, before or after that store has done its part.</summary>
    /// <returns>Whether that many calls were made so far.</returns>
    private Func<bool> FailStoreCall(int number, bool afterwards)
    {
        var calls = 0;
        Task Count() => ++calls == number ? Task.FromException(StoreFailure()) : Task.CompletedTask;
        if (afterwards)
        {
            _deleted.After = _ => Count();
            _shares.After = _ => Count();
            _store.After = _ => Count();
        }
        else
        {
            _deleted.Before = _ => Count();
            _shares.Before = _ => Count();
            _store.Before = _ => Count();
            _pictures.Before = _ => Count();
            _recipes.BeforeGetForUpdate = (_, _) => Count();
        }

        return () => calls >= number;
    }

    private void StopFailing()
    {
        _deleted.Before = _deleted.After = null;
        _shares.Before = _shares.After = null;
        _store.Before = _store.After = null;
        _pictures.Before = null;
        _recipes.BeforeGetForUpdate = null;
    }

    // ---- Delete ----

    [Fact]
    public async Task A_deleted_recipe_is_kept_and_its_link_its_public_copy_and_its_picture_are_gone()
    {
        await AddPictureAsync();
        var token = await TurnOn();
        await PublishAsync();

        var id = await DeleteAsync();

        Assert.Empty(_recipes.All);
        Assert.Empty(_pictures.Keys);
        Assert.False(await Works(token));
        AssertNothingPublicOrShared();
        var kept = Assert.Single((await _keeping.ListAsync(Me, None)).Recipes);
        Assert.Equal((id, Id, "Toast", 30), (kept.Recipe.Id, kept.Recipe.RecipeId, kept.Recipe.Title, kept.DaysLeft));
        Assert.Equal("2026-01-02T03:04:05.000Z", kept.Recipe.DeletedAt);
    }

    [Fact]
    public async Task A_recipe_that_is_not_there_is_not_found_and_what_is_left_of_it_goes()
    {
        await TurnOn();
        await PublishAsync();
        _pictures.Add(Me, Id, "0123456789abcdef", [1]);
        _recipes.Remove(Me, Id);

        var result = await _keeping.DeleteAsync(Me, Id, expectedVersion: null, mustBeKept: true, None);

        Assert.Equal(RecipeResultStatus.NotFound, result.Status);
        AssertNothingPublicOrShared();
        Assert.Empty(_pictures.Keys);
        Assert.Equal(0, _deleted.Count);
    }

    [Fact]
    public async Task Another_user_deletes_only_their_own()
    {
        var result = await _keeping.DeleteAsync(Other, Id, expectedVersion: null, mustBeKept: true, None);

        Assert.Equal(RecipeResultStatus.NotFound, result.Status);
        Assert.Single(_recipes.All);
        Assert.Equal(0, _deleted.Count);
    }

    [Fact]
    public async Task A_conditional_delete_keeps_the_version_it_names()
    {
        var version = (await _recipes.GetForUpdateAsync(Me, Id, None))!.Version;

        var result = await _keeping.DeleteAsync(Me, Id, version, mustBeKept: true, None);

        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        Assert.Equal([result.Value!.DeletedId!], _deleted.KeptIds);
        Assert.Empty(_recipes.All);
    }

    [Theory]
    [InlineData("\"another\"")]
    [InlineData("W/")]
    [InlineData("*")]
    [InlineData("")]
    public async Task A_conditional_delete_at_another_version_changes_nothing_and_never_reaches_the_store(string expected)
    {
        var current = (await _recipes.GetForUpdateAsync(Me, Id, None))!.Version;
        var token = await TurnOn();
        await PublishAsync();

        var result = await _keeping.DeleteAsync(
            Me, Id, expected == "W/" ? "W/" + current : expected, mustBeKept: true, None);

        Assert.Equal((RecipeResultStatus.PreconditionFailed, current), (result.Status, result.Version));
        Assert.Equal(RecipeService.PreconditionFailedMessage, result.Error);
        Assert.Equal(0, _deleted.CallsOf(InMemoryDeletedRecipeStore.Move));
        Assert.True(await Works(token));
        Assert.Single(_store.All);
    }

    [Fact]
    public async Task An_edit_at_the_same_moment_refuses_a_conditional_delete()
    {
        var token = await TurnOn();
        var version = (await _recipes.GetForUpdateAsync(Me, Id, None))!.Version;
        _recipes.BeforeDelete = (user, id) => _recipes.Add(InMemoryRecipeRepository.Sample(user, id, "Edited"));

        var result = await _keeping.DeleteAsync(Me, Id, version, mustBeKept: true, None);

        var now = (await _recipes.GetForUpdateAsync(Me, Id, None))!;
        Assert.Equal((RecipeResultStatus.PreconditionFailed, now.Version), (result.Status, result.Version));
        Assert.Equal("Edited", now.Recipe.Title);
        Assert.Equal(0, _deleted.Count);
        Assert.True(await Works(token));
    }

    [Fact]
    public async Task A_delete_at_the_same_moment_makes_a_conditional_delete_find_nothing()
    {
        await TurnOn();
        var version = (await _recipes.GetForUpdateAsync(Me, Id, None))!.Version;
        _deleted.Before = _ =>
        {
            _recipes.Remove(Me, Id);
            return Task.CompletedTask;
        };

        var result = await _keeping.DeleteAsync(Me, Id, version, mustBeKept: true, None);

        Assert.Equal(RecipeResultStatus.NotFound, result.Status);
        AssertNothingPublicOrShared();
    }

    [Fact]
    public async Task An_edit_at_the_same_moment_as_a_plain_delete_is_what_is_kept()
    {
        _recipes.BeforeDelete = (user, id) =>
        {
            _recipes.BeforeDelete = null;
            _recipes.Add(InMemoryRecipeRepository.Sample(user, id, "Edited"));
        };

        await DeleteAsync();

        Assert.Equal(["Edited"], await KeptTitlesAsync());
        Assert.Empty(_recipes.All);
    }

    /// <summary>Whichever step fails, the recipe is there or kept, and the same request again finishes the job.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Every_step_of_a_delete_can_fail_and_the_same_request_again_finishes(bool afterwards)
    {
        var failures = 0;
        for (var number = 1; ; number++)
        {
            _recipes.Add(InMemoryRecipeRepository.Sample(Me, Id));
            var before = await AddPictureAsync();
            await TurnOn();
            await PublishAsync();
            var reached = FailStoreCall(number, afterwards);
            var error = await Record.ExceptionAsync(
                () => _keeping.DeleteAsync(Me, Id, expectedVersion: null, mustBeKept: true, None));
            StopFailing();
            if (!reached())
            {
                Assert.Null(error);
                break;
            }

            failures++;
            Assert.True(error is null or RecipeStoreException, $"Call {number}: {error}");
            Assert.True(_recipes.All.Count + _deleted.KeptIds.Count == 1, $"Call {number}: the recipe is lost or there twice.");

            await _keeping.DeleteAsync(Me, Id, expectedVersion: null, mustBeKept: true, None);

            Assert.Empty(_recipes.All);
            Assert.Empty(_pictures.Keys);
            AssertNothingPublicOrShared();
            var back = await RestoreAsync(Assert.Single(_deleted.KeptIds));
            Assert.Equivalent(before, back.Recipe, strict: true);
            Assert.Equal([(Me, Id)], _pictures.Keys);
            await _keeping.DeleteUserDataAsync(Me, UserDataParts.Recipes, None);
        }

        Assert.InRange(failures, 6, 40);
    }

    [Theory]
    [InlineData("sharing")]
    [InlineData("picture")]
    [InlineData("public copy")]
    public async Task A_throttled_clean_up_after_the_delete_does_not_say_that_nothing_was_deleted(string step)
    {
        await AddPictureAsync();
        await TurnOn();
        await PublishAsync();
        void Throttle() => throw StoreFailure(RecipeStoreFailureKind.Throttled);
        _deleted.After = _ =>
        {
            _deleted.After = null;
            switch (step)
            {
                case "sharing":
                    _shares.Before = _ => Task.Run(Throttle);
                    break;
                case "picture":
                    _pictures.Before = _ => Task.Run(Throttle);
                    break;
                default:
                    _store.Before = _ => Task.Run(Throttle);
                    break;
            }

            return Task.CompletedTask;
        };

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => DeleteAsync());

        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.Single(_deleted.KeptIds);
    }

    [Fact]
    public async Task A_throttled_move_is_passed_on_as_it_is_and_nothing_is_changed()
    {
        var token = await TurnOn();
        _deleted.Before = _ => throw StoreFailure(RecipeStoreFailureKind.Throttled);

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => DeleteAsync());

        Assert.Equal(RecipeStoreFailureKind.Throttled, error.Kind);
        Assert.Single(_recipes.All);
        Assert.True(await Works(token));
    }

    [Theory]
    [InlineData("sharing")]
    [InlineData("picture")]
    [InlineData("public copy")]
    public async Task A_restore_beside_the_clean_up_of_the_delete_is_not_deleted_again(string step)
    {
        var before = await AddPictureAsync();
        await TurnOn();
        await PublishAsync();
        RestoreResult? restored = null;
        async Task RestoreOnce()
        {
            if (restored is null && _deleted.KeptIds is [var id])
            {
                _shares.Before = null;
                _pictures.Before = null;
                _store.Before = null;
                restored = await RestoreAsync(id);
            }
        }

        switch (step)
        {
            case "sharing":
                _shares.Before = _ => RestoreOnce();
                break;
            case "picture":
                _pictures.Before = _ => RestoreOnce();
                break;
            default:
                _store.Before = _ => RestoreOnce();
                break;
        }

        await DeleteAsync();

        Assert.Equal(RestoreResultStatus.Ok, restored?.Status);
        Assert.Equivalent(before, Stored(), strict: true);
        Assert.Equal([(Me, Id)], _pictures.Keys);
        AssertNothingPublicOrShared();
    }

    [Fact]
    public async Task A_caller_who_leaves_after_the_move_does_not_stop_the_rest()
    {
        await AddPictureAsync();
        await TurnOn();
        await PublishAsync();
        for (var i = 0; i < DeletedRecipeService.MaxKept; i++)
        {
            _deleted.Add(InMemoryRecipeRepository.Sample(Me, $"old-{i}"), _clock.GetUtcNow().AddDays(-1));
        }

        using var leaving = new CancellationTokenSource();
        _deleted.After = _ => leaving.CancelAsync();

        var result = await _keeping.DeleteAsync(Me, Id, expectedVersion: null, mustBeKept: true, leaving.Token);

        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        AssertNothingPublicOrShared();
        Assert.Empty(_pictures.Keys);
        Assert.Equal(DeletedRecipeService.MaxKept, _deleted.Count);
    }

    [Fact]
    public async Task A_recipe_too_large_to_keep_is_deleted_for_good_when_nobody_was_promised_an_undo()
    {
        foreach (var conditional in new[] { false, true })
        {
            // Large only at the end: a picture or a public copy of one this large is refused.
            _recipes.Add(InMemoryRecipeRepository.Sample(Me, Id));
            await AddPictureAsync();
            await TurnOn();
            await PublishAsync();
            _recipes.Add(TooLarge with { Photo = Stored().Photo });
            var version = conditional ? (await _recipes.GetForUpdateAsync(Me, Id, None))!.Version : null;

            var result = await _keeping.DeleteAsync(Me, Id, version, mustBeKept: false, None);

            Assert.Equal((RecipeResultStatus.Ok, null), (result.Status, result.Value?.DeletedId));
            Assert.Empty(_recipes.All);
            Assert.Empty(_pictures.Keys);
            AssertNothingPublicOrShared();
            Assert.Equal(0, _deleted.Count);
        }
    }

    [Fact]
    public async Task A_recipe_too_large_to_keep_and_edited_meanwhile_is_not_deleted_at_the_old_version()
    {
        _recipes.Add(TooLarge);
        var version = (await _recipes.GetForUpdateAsync(Me, Id, None))!.Version;
        _recipes.BeforeDelete = (_, _) => _recipes.Add(TooLarge with { Title = "Edited" });

        var result = await _keeping.DeleteAsync(Me, Id, version, mustBeKept: false, None);

        Assert.Equal(RecipeResultStatus.PreconditionFailed, result.Status);
        Assert.Equal("Edited", Stored().Title);
    }

    /// <summary>Only "too large" means for good; whatever else goes wrong, the recipe is there or kept.</summary>
    [Theory]
    [InlineData("throttled", false)]
    [InlineData("unavailable", false)]
    [InlineData("unavailable", true)]
    [InlineData("bug", false)]
    [InlineData("cancelled", false)]
    public async Task A_plain_delete_whose_move_fails_never_deletes_for_good(string failure, bool afterwards)
    {
        Task Fail(string call) => call != InMemoryDeletedRecipeStore.Move ? Task.CompletedTask : Task.FromException(failure switch
        {
            "throttled" => StoreFailure(RecipeStoreFailureKind.Throttled),
            "unavailable" => StoreFailure(),
            "bug" => new InvalidOperationException("bug"),
            _ => new OperationCanceledException(),
        });
        if (afterwards)
        {
            _deleted.After = Fail;
        }
        else
        {
            _deleted.Before = Fail;
        }

        Assert.NotNull(await Record.ExceptionAsync(
            () => _keeping.DeleteAsync(Me, Id, expectedVersion: null, mustBeKept: false, None)));

        Assert.Equal(afterwards ? 0 : 1, _recipes.All.Count);
        Assert.Equal(afterwards ? 1 : 0, _deleted.KeptIds.Count);
    }

    [Fact]
    public async Task A_recipe_too_large_to_keep_is_not_deleted_when_it_must_be_kept()
    {
        _recipes.Add(TooLarge);
        var token = await TurnOn();

        var result = await _keeping.DeleteAsync(Me, Id, expectedVersion: null, mustBeKept: true, None);

        Assert.Equal((RecipeResultStatus.LimitReached, DeletedRecipeService.TooLargeMessage), (result.Status, result.Error));
        Assert.Single(_recipes.All);
        Assert.Equal(0, _deleted.Count);
        Assert.True(await Works(token));
    }

    // ---- Room for the kept recipes ----

    [Fact]
    public async Task The_hundred_and_first_deleted_recipe_pushes_out_the_oldest()
    {
        var oldest = _deleted.Add(InMemoryRecipeRepository.Sample(Me, "oldest"), _clock.GetUtcNow().AddDays(-3));
        for (var i = 0; i < DeletedRecipeService.MaxKept - 2; i++)
        {
            _deleted.Add(InMemoryRecipeRepository.Sample(Me, $"old-{i}"), _clock.GetUtcNow().AddDays(-2));
        }

        var theirs = _deleted.Add(InMemoryRecipeRepository.Sample(Other, "theirs"), _clock.GetUtcNow().AddDays(-9));
        var hundredth = await DeleteAsync();
        Assert.Contains(oldest, _deleted.KeptIds);

        _recipes.Add(InMemoryRecipeRepository.Sample(Me, "r-2"));
        var last = await DeleteAsync("r-2");

        Assert.Equal(DeletedRecipeService.MaxKept + 1, _deleted.Count);
        Assert.DoesNotContain(oldest, _deleted.KeptIds);
        Assert.All([hundredth, last, theirs], id => Assert.Contains(id, _deleted.KeptIds));
    }

    [Fact]
    public async Task More_than_20_MB_push_out_as_many_of_the_oldest_as_it_takes()
    {
        var now = _clock.GetUtcNow();
        var first = _deleted.Add(InMemoryRecipeRepository.Sample(Me, "a"), now.AddDays(-3), bytes: 100);
        var second = _deleted.Add(InMemoryRecipeRepository.Sample(Me, "b"), now.AddDays(-2), bytes: 9_999_900);
        var third = _deleted.Add(InMemoryRecipeRepository.Sample(Me, "c"), now.AddDays(-1), bytes: 10_000_000);

        var last = await DeleteAsync();

        // 20 MB exactly was allowed; the last few hundred bytes cost the first and then the second.
        Assert.Equal([third, last], _deleted.KeptIds);
        Assert.DoesNotContain(first, _deleted.KeptIds);
        Assert.DoesNotContain(second, _deleted.KeptIds);
    }

    [Fact]
    public async Task Exactly_20_MB_stay()
    {
        _deleted.Add(InMemoryRecipeRepository.Sample(Me, "probe"), _clock.GetUtcNow());
        var size = (await _deleted.ListAsync(Me, None)).Single().Bytes;
        await _deleted.RemoveAllAsync(Me, None);
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, "probe"));
        var old = _deleted.Add(
            InMemoryRecipeRepository.Sample(Me, "old"), _clock.GetUtcNow().AddDays(-1), DeletedRecipeService.MaxKeptBytes - size);

        await DeleteAsync("probe");

        Assert.Contains(old, _deleted.KeptIds);
        Assert.Equal(2, _deleted.Count);
    }

    [Theory]
    [InlineData(InMemoryDeletedRecipeStore.List)]
    [InlineData(InMemoryDeletedRecipeStore.Remove)]
    public async Task A_failure_to_make_room_does_not_fail_the_delete_and_the_next_one_makes_it(string step)
    {
        for (var i = 0; i < DeletedRecipeService.MaxKept; i++)
        {
            _deleted.Add(InMemoryRecipeRepository.Sample(Me, $"old-{i}"), _clock.GetUtcNow().AddDays(-1));
        }

        _deleted.Before = call => call == step ? throw StoreFailure(RecipeStoreFailureKind.Throttled) : Task.CompletedTask;
        await DeleteAsync();
        Assert.Equal(DeletedRecipeService.MaxKept + 1, _deleted.Count);
        _deleted.Before = null;

        _recipes.Add(InMemoryRecipeRepository.Sample(Me, "r-2"));
        await DeleteAsync("r-2");

        Assert.Equal(DeletedRecipeService.MaxKept, _deleted.Count);
    }

    [Fact]
    public async Task A_bug_while_making_room_is_not_hidden()
    {
        _deleted.Before = call =>
            call == InMemoryDeletedRecipeStore.List ? throw new InvalidOperationException("bug") : Task.CompletedTask;

        await Assert.ThrowsAsync<InvalidOperationException>(() => DeleteAsync());
    }

    // ---- The switch ----

    [Fact]
    public async Task With_the_switch_off_a_delete_that_must_be_kept_is_refused()
    {
        _on = false;
        var token = await TurnOn();

        var result = await _keeping.DeleteAsync(Me, Id, expectedVersion: null, mustBeKept: true, None);

        Assert.Equal((RecipeResultStatus.Conflict, DeletedRecipeService.SwitchedOffMessage), (result.Status, result.Error));
        Assert.Single(_recipes.All);
        Assert.True(await Works(token));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task With_the_switch_off_any_other_delete_is_for_good_as_before(bool conditional)
    {
        _on = false;
        await AddPictureAsync();
        await TurnOn();
        await PublishAsync();
        var version = conditional ? (await _recipes.GetForUpdateAsync(Me, Id, None))!.Version : null;

        var first = await _keeping.DeleteAsync(Me, Id, version, mustBeKept: false, None);
        var second = await _keeping.DeleteAsync(Me, Id, version, mustBeKept: false, None);

        Assert.Equal((RecipeResultStatus.Ok, null), (first.Status, first.Value!.DeletedId));
        Assert.Equal(RecipeResultStatus.NotFound, second.Status);
        Assert.Empty(_recipes.All);
        Assert.Empty(_pictures.Keys);
        AssertNothingPublicOrShared();
        Assert.Equal(0, _deleted.CallsOf(InMemoryDeletedRecipeStore.Move));
        Assert.Equal(0, _deleted.Count);
    }

    [Fact]
    public async Task With_the_switch_off_another_version_is_refused_as_before()
    {
        _on = false;
        var current = (await _recipes.GetForUpdateAsync(Me, Id, None))!.Version;

        var result = await _keeping.DeleteAsync(Me, Id, "\"another\"", mustBeKept: false, None);

        Assert.Equal(
            (RecipeResultStatus.PreconditionFailed, current, RecipeService.PreconditionFailedMessage),
            (result.Status, result.Version, result.Error));
        Assert.Single(_recipes.All);
    }

    [Fact]
    public async Task With_the_switch_off_what_is_kept_can_be_listed_restored_and_deleted()
    {
        var first = await DeleteAsync();
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, "r-2"));
        var second = await DeleteAsync("r-2");
        _on = false;

        Assert.Equal(2, (await _keeping.ListAsync(Me, None)).Recipes.Count);
        Assert.Equal(RestoreResultStatus.Ok, (await RestoreAsync(first)).Status);
        await _keeping.DeleteForeverAsync(Me, second, None);

        Assert.Empty(_deleted.KeptIds);
        Assert.Equal(Id, Assert.Single(_recipes.All).Id);
    }

    // ---- The list ----

    [Fact]
    public async Task The_days_left_are_rounded_up_and_after_30_days_it_is_not_listed()
    {
        var id = await DeleteAsync();
        async Task<int?> DaysLeftAsync() => (await _keeping.ListAsync(Me, None)).Recipes.SingleOrDefault()?.DaysLeft;

        Assert.Equal(30, await DaysLeftAsync());
        _clock.Advance(TimeSpan.FromMilliseconds(1));
        Assert.Equal(30, await DaysLeftAsync());
        _clock.Advance(TimeSpan.FromDays(1));
        Assert.Equal(29, await DaysLeftAsync());
        _clock.Advance(TimeSpan.FromDays(29) - TimeSpan.FromMilliseconds(2));
        Assert.Equal(1, await DaysLeftAsync());
        _clock.Advance(TimeSpan.FromMilliseconds(1));

        Assert.Null(await DaysLeftAsync());
        Assert.Equal([id], _deleted.KeptIds);
    }

    [Fact]
    public async Task A_recipe_deleted_by_a_clock_ahead_of_this_one_has_30_days_and_not_more()
    {
        _deleted.Add(InMemoryRecipeRepository.Sample(Me, "x"), _clock.GetUtcNow().AddMinutes(5));

        Assert.Equal(30, Assert.Single((await _keeping.ListAsync(Me, None)).Recipes).DaysLeft);
    }

    [Theory]
    [InlineData(99, 1_000, false)]
    [InlineData(100, 1_000, true)]
    [InlineData(1, 18_999_999, false)]
    [InlineData(1, 19_000_000, true)]
    public async Task The_list_says_when_it_is_full(int count, long bytes, bool full)
    {
        for (var i = 0; i < count; i++)
        {
            _deleted.Add(InMemoryRecipeRepository.Sample(Me, $"old-{i}"), _clock.GetUtcNow(), bytes);
        }

        var list = await _keeping.ListAsync(Me, None);

        Assert.Equal((count, full), (list.Recipes.Count, list.Full));
    }

    [Fact]
    public async Task Expired_recipes_do_not_make_the_list_full()
    {
        for (var i = 0; i < DeletedRecipeService.MaxKept; i++)
        {
            _deleted.Add(InMemoryRecipeRepository.Sample(Me, $"old-{i}"), _clock.GetUtcNow().AddDays(-30));
        }

        var list = await _keeping.ListAsync(Me, None);

        Assert.Equal((0, false), (list.Recipes.Count, list.Full));
    }

    // ---- Restore ----

    [Fact]
    public async Task A_restore_brings_the_recipe_and_its_picture_back_and_not_its_links()
    {
        var before = await AddPictureAsync();
        var token = await TurnOn();
        await PublishAsync();
        var id = await DeleteAsync();
        _clock.Advance(TimeSpan.FromDays(3));

        var result = await RestoreAsync(id);

        Assert.Equal((RestoreResultStatus.Ok, false), (result.Status, result.NewId));
        Assert.Equivalent(before, result.Recipe, strict: true);
        Assert.Equal((await _recipes.GetForUpdateAsync(Me, Id, None))!.Version, result.Version);
        Assert.Equal(TestJpeg.Photo(1).Hash, (await _ownPhotos.FindAsync(Me, Id, None))!.Hash);
        Assert.False(await Works(token));
        AssertNothingPublicOrShared();
        Assert.Empty(await KeptTitlesAsync());
    }

    [Theory]
    [MemberData(nameof(MalformedIds))]
    public async Task An_id_of_another_form_reads_and_deletes_nothing(string? id)
    {
        await DeleteAsync();
        var calls = _deleted.CallsOf(InMemoryDeletedRecipeStore.Remove);

        Assert.Equal(RestoreResultStatus.NotFound, (await RestoreAsync(id!)).Status);
        await _keeping.DeleteForeverAsync(Me, id!, None);

        Assert.Equal(0, _deleted.CallsOf(InMemoryDeletedRecipeStore.Find));
        Assert.Equal(calls, _deleted.CallsOf(InMemoryDeletedRecipeStore.Remove));
        Assert.Single(_deleted.KeptIds);
    }

    [Fact]
    public async Task An_unknown_id_and_another_users_id_are_not_found()
    {
        var id = await DeleteAsync();

        Assert.Equal(RestoreResultStatus.NotFound, (await RestoreAsync("deleted-" + new string('a', 64))).Status);
        Assert.Equal(RestoreResultStatus.NotFound, (await _keeping.RestoreAsync(Other, id, None)).Status);
        await _keeping.DeleteForeverAsync(Other, id, None);
        await _keeping.EmptyAsync(Other, None);

        Assert.Empty(_recipes.All);
        Assert.Equal([id], _deleted.KeptIds);
    }

    [Theory]
    [InlineData(-1, RestoreResultStatus.Ok)]
    [InlineData(0, RestoreResultStatus.NotFound)]
    public async Task After_30_days_it_cannot_be_restored_although_the_store_still_has_it(int milliseconds, RestoreResultStatus expected)
    {
        var id = await DeleteAsync();
        _clock.Advance(TimeSpan.FromDays(30) + TimeSpan.FromMilliseconds(milliseconds));

        Assert.Equal(expected, (await RestoreAsync(id)).Status);
    }

    /// <summary>Whichever step fails, nothing is lost or doubled, and the same request again restores it.</summary>
    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task Every_step_of_a_restore_can_fail_and_the_same_request_again_finishes(bool afterwards, bool oldIdInUse)
    {
        var failures = 0;
        for (var number = 1; ; number++)
        {
            _recipes.Add(InMemoryRecipeRepository.Sample(Me, Id));
            var before = await AddPictureAsync();
            var id = await DeleteAsync();
            if (oldIdInUse)
            {
                _recipes.Add(InMemoryRecipeRepository.Sample(Me, Id, "Another"));
            }

            var others = _recipes.All.Count;
            var reached = FailStoreCall(number, afterwards);
            var error = await Record.ExceptionAsync(() => RestoreAsync(id));
            StopFailing();
            if (!reached())
            {
                Assert.Null(error);
                break;
            }

            failures++;
            Assert.IsType<RecipeStoreException>(error);
            Assert.True(_recipes.All.Count - others + _deleted.KeptIds.Count == 1, $"Call {number}: lost or there twice.");

            var result = await RestoreAsync(id);

            Assert.Equal((RestoreResultStatus.Ok, oldIdInUse), (result.Status, result.NewId));
            Assert.Equivalent(before with { Id = result.Recipe!.Id }, result.Recipe, strict: true);
            Assert.Equal(others + 1, _recipes.All.Count);
            Assert.Equal([(Me, result.Recipe.Id)], _pictures.Keys);
            Assert.Empty(_deleted.KeptIds);
            await _keeping.DeleteUserDataAsync(Me, UserDataParts.Recipes, None);
        }

        Assert.InRange(failures, 2, 40);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task The_same_restore_again_after_a_lost_answer_gets_the_same_answer(bool oldIdInUse)
    {
        await AddPictureAsync();
        var id = await DeleteAsync();
        if (oldIdInUse)
        {
            _recipes.Add(InMemoryRecipeRepository.Sample(Me, Id, "Another"));
        }

        _deleted.After = call => call == InMemoryDeletedRecipeStore.Restore ? throw StoreFailure() : Task.CompletedTask;
        await Assert.ThrowsAsync<RecipeStoreException>(() => RestoreAsync(id));
        _deleted.After = null;
        _clock.Advance(TimeSpan.FromHours(1));

        var second = await RestoreAsync(id);
        var third = await RestoreAsync(id);

        Assert.Equal((RestoreResultStatus.Ok, oldIdInUse), (second.Status, second.NewId));
        Assert.Equal((second.Recipe!.Id, second.Version, second.NewId), (third.Recipe!.Id, third.Version, third.NewId));
        Assert.Equal(oldIdInUse ? 2 : 1, _recipes.All.Count);
        Assert.Equal(1, _deleted.CallsOf(InMemoryDeletedRecipeStore.Restore));
    }

    [Fact]
    public async Task A_recipe_restored_and_deleted_again_is_restored_by_its_new_id_only()
    {
        var first = await DeleteAsync();
        await RestoreAsync(first);
        var second = await DeleteAsync();

        Assert.NotEqual(first, second);
        Assert.Equal(RestoreResultStatus.NotFound, (await RestoreAsync(first)).Status);
        Assert.Equal(RestoreResultStatus.Ok, (await RestoreAsync(second)).Status);
        Assert.Single(_recipes.All);
    }

    [Fact]
    public async Task Another_restore_just_before_the_write_gives_both_the_same_recipe()
    {
        var id = await DeleteAsync();
        RestoreResult? first = null;
        _deleted.Before = async call =>
        {
            if (call == InMemoryDeletedRecipeStore.Restore)
            {
                _deleted.Before = null;
                first = await RestoreAsync(id);
            }
        };

        var second = await RestoreAsync(id);

        Assert.Equal((RestoreResultStatus.Ok, RestoreResultStatus.Ok), (first!.Status, second.Status));
        Assert.Equal((first.Version, false), (second.Version, second.NewId));
        Assert.Single(_recipes.All);
    }

    [Fact]
    public async Task Many_restores_at_once_give_one_recipe()
    {
        await AddPictureAsync();
        var id = await DeleteAsync();

        var results = await Task.WhenAll(Enumerable.Range(0, 20).Select(_ => Task.Run(() => RestoreAsync(id))));

        Assert.All(results, r => Assert.Equal((RestoreResultStatus.Ok, Id, false), (r.Status, r.Recipe?.Id, r.NewId)));
        Assert.Single(_recipes.All);
        Assert.Equal([(Me, Id)], _pictures.Keys);
    }

    [Fact]
    public async Task Two_restores_of_one_recipe_into_the_last_place_both_succeed()
    {
        var id = await DeleteAsync();
        AddMany(RecipeService.MaxRecipesPerUser - 1);
        RestoreResult? first = null;
        _recipes.BeforeCount = async _ =>
        {
            _recipes.BeforeCount = null;
            first = await RestoreAsync(id);
        };

        var second = await RestoreAsync(id);

        Assert.Equal((RestoreResultStatus.Ok, RestoreResultStatus.Ok), (first!.Status, second.Status));
        Assert.Equal(first.Version, second.Version);
        Assert.Equal(RecipeService.MaxRecipesPerUser, _recipes.All.Count);
    }

    [Fact]
    public async Task A_recipe_removed_for_good_while_it_is_restored_is_not_found()
    {
        var id = await DeleteAsync();
        _deleted.Before = async call =>
        {
            if (call == InMemoryDeletedRecipeStore.Restore)
            {
                _deleted.Before = null;
                await _keeping.DeleteForeverAsync(Me, id, None);
            }
        };

        Assert.Equal(RestoreResultStatus.NotFound, (await RestoreAsync(id)).Status);
        Assert.Empty(_recipes.All);
    }

    /// <summary>"Restore missing" makes the sample again while the deleted one is still kept.</summary>
    [Fact]
    public async Task A_sample_recreated_meanwhile_keeps_its_id_its_link_and_its_public_copy()
    {
        await AddSamples();
        _recipes.Add(Stored("seed-1") with { Notes = "Mine." });
        await AddPictureAsync(1, "seed-1");
        var id = await DeleteAsync("seed-1");
        _clock.Advance(TimeSpan.FromSeconds(1));
        await _restore.RestoreAsync(Me, SampleRestoreMode.Missing, None);
        await AddPictureAsync(2, "seed-1");
        var token = await TurnOn("seed-1");
        await PublishAsync("seed-1");
        var recreated = Stored("seed-1");

        var result = await RestoreAsync(id);

        Assert.Equal((RestoreResultStatus.Ok, true), (result.Status, result.NewId));
        Assert.True(Guid.TryParseExact(result.Recipe!.Id, "D", out _));
        Assert.Equal("Mine.", result.Recipe.Notes);
        Assert.Equal(TestJpeg.Photo(1).Hash, (await _ownPhotos.FindAsync(Me, result.Recipe.Id, None))!.Hash);
        Assert.Same(recreated, Stored("seed-1"));
        Assert.Equal(TestJpeg.Photo(2).Hash, (await _ownPhotos.FindAsync(Me, "seed-1", None))!.Hash);
        Assert.True(await Works(token));
        Assert.Equal("seed-1", Assert.Single(_store.All).RecipeId);
    }

    [Fact]
    public async Task A_recipe_that_takes_the_old_id_just_before_the_write_is_not_overwritten()
    {
        var id = await DeleteAsync();
        _deleted.Before = call =>
        {
            if (call == InMemoryDeletedRecipeStore.Restore)
            {
                _deleted.Before = null;
                _recipes.Add(InMemoryRecipeRepository.Sample(Me, Id, "Another"));
            }

            return Task.CompletedTask;
        };

        var result = await RestoreAsync(id);

        Assert.Equal((RestoreResultStatus.Ok, true, "Toast"), (result.Status, result.NewId, result.Recipe!.Title));
        Assert.Equal("Another", Stored().Title);
        Assert.Equal(2, _recipes.All.Count);
    }

    [Fact]
    public async Task A_restore_that_always_loses_gives_up_and_keeps_the_recipe()
    {
        var id = await DeleteAsync();

        // Both ids it could have are in use.
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, Id, "Another"));
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, ExpectedNewId(id), "A third"));

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => RestoreAsync(id));

        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.Equal(3, _deleted.CallsOf(InMemoryDeletedRecipeStore.Restore));
        Assert.Equal([id], _deleted.KeptIds);
        Assert.Equal(["A third", "Another"], _recipes.All.Select(r => r.Title).Order());
    }

    /// <summary>The start of the SHA-256 of the deleted recipe's id, as a version 8 GUID.</summary>
    private static string ExpectedNewId(string deletedId)
    {
        var hex = Convert.ToHexStringLower(
            System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.ASCII.GetBytes(deletedId)))[..32].ToCharArray();
        hex[12] = '8';
        hex[16] = "89ab"[Convert.ToInt32(hex[16].ToString(), 16) & 3];
        return Guid.ParseExact(new string(hex), "N").ToString();
    }

    /// <summary>
    /// The link is bound to the time the recipe was created, which comes back. So what a delete that failed
    /// half-way left must go before the recipe is there again.
    /// </summary>
    [Fact]
    public async Task What_a_failed_clean_up_left_stays_dead_after_the_restore()
    {
        await AddPictureAsync();
        var token = await TurnOn();
        await PublishAsync();
        _shares.Before = _ => throw StoreFailure();
        await Assert.ThrowsAsync<RecipeStoreException>(() => DeleteAsync());
        _shares.Before = null;
        Assert.Single(_shares.Shares);
        Assert.Single(_store.All);
        var id = Assert.Single(_deleted.KeptIds);

        Assert.Equal(RestoreResultStatus.Ok, (await RestoreAsync(id)).Status);

        Assert.False(await Works(token));
        AssertNothingPublicOrShared();
        Assert.Equal([(Me, Id)], _pictures.Keys);
    }

    [Theory]
    [InlineData("sharing")]
    [InlineData("public copy")]
    public async Task Without_ending_the_old_links_nothing_is_restored(string step)
    {
        await TurnOn();
        await PublishAsync();
        _shares.Before = _ => throw StoreFailure();
        await Assert.ThrowsAsync<RecipeStoreException>(() => DeleteAsync());
        if (step == "public copy")
        {
            _shares.Before = null;
            _store.Before = _ => throw StoreFailure();
        }

        var id = Assert.Single(_deleted.KeptIds);
        await Assert.ThrowsAsync<RecipeStoreException>(() => RestoreAsync(id));

        Assert.Empty(_recipes.All);
        Assert.Equal([id], _deleted.KeptIds);
        Assert.Equal(0, _deleted.CallsOf(InMemoryDeletedRecipeStore.Restore));
    }

    // ---- Room for a restored recipe ----

    private async Task AssertRefusedAsync(string id, RestoreLimit limit, string message)
    {
        var result = await RestoreAsync(id);

        Assert.Equal((RestoreResultStatus.LimitReached, limit, message), (result.Status, result.Limit, result.Error));
        Assert.Null(result.Recipe);
        Assert.Equal([id], _deleted.KeptIds);
        Assert.DoesNotContain(_recipes.All, r => r.Id == Id);
        Assert.Equal(0, _deleted.CallsOf(InMemoryDeletedRecipeStore.Restore));
    }

    [Fact]
    public async Task There_is_no_room_past_1000_recipes()
    {
        var id = await DeleteAsync();
        AddMany(RecipeService.MaxRecipesPerUser);

        await AssertRefusedAsync(id, RestoreLimit.Recipes, RecipeLimit.LimitReachedMessage);

        _recipes.Remove(Me, "many-0");
        Assert.Equal(RestoreResultStatus.Ok, (await RestoreAsync(id)).Status);
    }

    [Fact]
    public async Task There_is_no_room_past_20_MB_of_recipes()
    {
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, Id) with { Notes = new string('n', 1_000_000) });
        var id = await DeleteAsync();
        for (var i = 0; i < 20; i++)
        {
            _recipes.Add(InMemoryRecipeRepository.Sample(Me, $"large-{i}") with { Notes = new string('n', 990_000) });
        }

        await AssertRefusedAsync(id, RestoreLimit.Storage, RecipeStorageLimit.LimitReachedMessage);

        _recipes.Remove(Me, "large-0");
        Assert.Equal(RestoreResultStatus.Ok, (await RestoreAsync(id)).Status);
    }

    [Fact]
    public async Task There_is_no_room_past_100_pictures_for_a_recipe_that_has_one()
    {
        await AddPictureAsync();
        var id = await DeleteAsync();
        for (var i = 0; i < RecipePhotoService.MaxPhotosPerUser; i++)
        {
            _pictures.Add(Me, $"other-{i}", "0123456789abcdef", [1]);
        }

        await AssertRefusedAsync(id, RestoreLimit.Photos, RecipePhotoService.LimitReachedMessage);
    }

    [Fact]
    public async Task A_recipe_without_a_picture_needs_no_room_for_one()
    {
        var id = await DeleteAsync();
        for (var i = 0; i < RecipePhotoService.MaxPhotosPerUser; i++)
        {
            _pictures.Add(Me, $"other-{i}", "0123456789abcdef", [1]);
        }

        Assert.Equal(RestoreResultStatus.Ok, (await RestoreAsync(id)).Status);
    }

    [Fact]
    public async Task A_picture_that_a_failed_clean_up_left_does_not_take_the_place_of_the_one_that_comes_back()
    {
        await AddPictureAsync();
        _shares.Before = _ => throw StoreFailure();
        await Assert.ThrowsAsync<RecipeStoreException>(() => DeleteAsync());
        _shares.Before = null;
        Assert.Equal([(Me, Id)], _pictures.Keys);
        for (var i = 0; i < RecipePhotoService.MaxPhotosPerUser - 1; i++)
        {
            _pictures.Add(Me, $"other-{i}", "0123456789abcdef", [1]);
        }

        Assert.Equal(RestoreResultStatus.Ok, (await RestoreAsync(Assert.Single(_deleted.KeptIds))).Status);
    }

    // ---- Delete forever, Empty, Delete My Data ----

    [Fact]
    public async Task Deleted_forever_is_gone_and_again_is_fine()
    {
        var id = await DeleteAsync();
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, "r-2"));
        var other = await DeleteAsync("r-2");

        await _keeping.DeleteForeverAsync(Me, id, None);
        await _keeping.DeleteForeverAsync(Me, id, None);

        Assert.Equal(RestoreResultStatus.NotFound, (await RestoreAsync(id)).Status);
        Assert.Equal([other], _deleted.KeptIds);
    }

    [Fact]
    public async Task Emptying_leaves_the_recipes_and_the_other_users()
    {
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, "r-2"));
        _recipes.Add(InMemoryRecipeRepository.Sample(Other, "r-3"));
        await DeleteAsync();
        var theirs = await DeleteAsync("r-3", Other);

        await _keeping.EmptyAsync(Me, None);

        Assert.Equal([theirs], _deleted.KeptIds);
        Assert.Equal("r-2", Assert.Single(_recipes.All).Id);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Delete_my_data_erases_what_is_kept_also_with_the_switch_off(bool on)
    {
        var restored = await DeleteAsync();
        await RestoreAsync(restored);
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, "r-2"));
        await DeleteAsync("r-2");
        var theirs = _deleted.Add(InMemoryRecipeRepository.Sample(Other, Id), _clock.GetUtcNow());
        _on = on;

        var deleted = await _keeping.DeleteUserDataAsync(Me, UserDataParts.Recipes | UserDataParts.MealPlan, None);

        Assert.Equal(1, deleted.Recipes);
        Assert.Empty(_recipes.All);
        Assert.Equal([theirs], _deleted.KeptIds);
        Assert.Equal(1, _deleted.Count);
    }

    [Fact]
    public async Task Delete_my_data_erases_a_recipe_that_was_deleted_while_it_ran()
    {
        var ran = false;
        _deleted.After = async call =>
        {
            if (call == InMemoryDeletedRecipeStore.RemoveAll && !ran)
            {
                ran = true;
                await DeleteAsync();
            }
        };

        await _keeping.DeleteUserDataAsync(Me, UserDataParts.Recipes, None);

        Assert.True(ran);
        Assert.Equal(0, _deleted.Count);
        Assert.Empty(_recipes.All);
    }

    /// <summary>Erasing what is kept can take a minute: nothing may stay public or shared until it is done.</summary>
    [Fact]
    public async Task Delete_my_data_ends_what_is_public_and_shared_before_it_erases_what_is_kept()
    {
        await DeleteAsync();
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, Id));
        var token = await TurnOn();
        await PublishAsync();
        Assert.True(await Works(token));
        Assert.NotEmpty(_store.All);
        _deleted.Before = call => call == InMemoryDeletedRecipeStore.RemoveAll ? throw StoreFailure() : Task.CompletedTask;

        await Assert.ThrowsAsync<RecipeStoreException>(() => _keeping.DeleteUserDataAsync(Me, UserDataParts.Recipes, None));

        Assert.False(await Works(token));
        AssertNothingPublicOrShared();
        Assert.Single(_recipes.All);
        Assert.Equal(1, _deleted.Count);
        _deleted.Before = null;

        await _keeping.DeleteUserDataAsync(Me, UserDataParts.Recipes, None);

        Assert.Empty(_recipes.All);
        Assert.Equal(0, _deleted.Count);
        AssertNothingPublicOrShared();
    }

    [Fact]
    public async Task Deleting_only_other_data_leaves_what_is_kept()
    {
        var id = await DeleteAsync();

        await _keeping.DeleteUserDataAsync(Me, UserDataParts.MealPlan | UserDataParts.ShoppingList, None);

        Assert.Equal([id], _deleted.KeptIds);
        Assert.Equal(0, _deleted.CallsOf(InMemoryDeletedRecipeStore.RemoveAll));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    public async Task Delete_my_data_that_failed_is_finished_by_the_same_request(int failing)
    {
        await DeleteAsync();
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, "r-2"));
        var calls = 0;
        _deleted.Before = _ => ++calls == failing ? throw StoreFailure() : Task.CompletedTask;
        await Assert.ThrowsAsync<RecipeStoreException>(() => _keeping.DeleteUserDataAsync(Me, UserDataParts.Recipes, None));
        _deleted.Before = null;

        await _keeping.DeleteUserDataAsync(Me, UserDataParts.Recipes, None);

        Assert.Equal(0, _deleted.Count);
        Assert.Empty(_recipes.All);
    }
}

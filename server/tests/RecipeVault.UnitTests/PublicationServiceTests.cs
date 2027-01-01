using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>Making a recipe public: what is refused, what an update keeps, and what other requests do meanwhile.</summary>
public sealed class PublicationServiceTests : PublishingTestBase
{
    private const string Other = "user-2";

    private Task<RecipeResult<PublicationState>> TryPublishAsync(PublicationChoices choices, string id = Id) =>
        _publishing.PublishAsync(Me, id, choices, None);

    private void AddRecipes(int count, Func<Recipe, Recipe>? change = null)
    {
        for (var i = 0; i < count; i++)
        {
            var recipe = InMemoryRecipeRepository.Sample(Me, $"many-{i}");
            _recipes.Add(change?.Invoke(recipe) ?? recipe);
        }
    }

    [Fact]
    public async Task Two_first_publishes_at_once_leave_one_public_copy()
    {
        // The second request runs whole when the first has read that nothing is public yet.
        PublicationState? second = null;
        _store.Before = async call =>
        {
            if (call == InMemoryPublicationStore.Save)
            {
                _store.Before = null;
                second = await PublishAsync();
            }
        };

        var first = await PublishAsync(choices: Choices(forNewAccounts: true));

        var stored = Assert.Single(_store.All);
        Assert.Equal((second!.Publication.PublicId, true), (stored.PublicId, stored.ForNewAccounts));
        Assert.Equal(stored.PublicId, first.Publication.PublicId);
    }

    [Fact]
    public async Task An_update_keeps_the_public_id_and_the_first_date_and_a_new_start_does_not()
    {
        var first = (await PublishAsync()).Publication;
        _clock.Advance(TimeSpan.FromDays(1));
        _recipes.Add(Stored() with { Title = "Better toast" });

        var updated = (await PublishAsync()).Publication;
        Assert.Equal((first.PublicId, first.PublishedAt, "Better toast"), (updated.PublicId, updated.PublishedAt, updated.Content.Title));

        await _unpublishing.RemoveAsync(Me, Id, None);
        Assert.NotEqual(first.PublicId, (await PublishAsync()).Publication.PublicId);
        Assert.Matches("^seed-pub-[0-9a-f]{16}$", first.PublicId);
    }

    [Fact]
    public async Task Another_picture_than_the_one_shown_is_a_conflict_and_changes_nothing()
    {
        var shown = await SavePhotoAsync(1);
        await PublishAsync(choices: Choices(photo: shown));
        var before = _store.All.Single();
        await SavePhotoAsync(2);

        var replaced = await TryPublishAsync(Choices(forNewAccounts: true, photo: shown));
        await _photos.RemoveAsync(Me, Id, None);
        var removed = await TryPublishAsync(Choices(forNewAccounts: true, photo: shown));

        Assert.All([replaced, removed], r => Assert.Equal((RecipeResultStatus.Conflict, PublicationService.PhotoChangedMessage), (r.Status, r.Error)));
        Assert.Same(before, _store.All.Single());
    }

    [Theory]
    [InlineData("Written on the phone")]
    [InlineData("")]
    [InlineData("with butter")]
    public async Task Other_notes_than_those_shown_are_a_conflict_and_change_nothing(string now)
    {
        _recipes.Add(Stored() with { Notes = "With butter" });
        await PublishAsync(choices: Choices(notes: "With butter"));
        var before = _store.All.Single();
        _recipes.Add(Stored() with { Notes = now });

        var refused = await TryPublishAsync(Choices(forNewAccounts: true, notes: "With butter"));

        Assert.Equal((RecipeResultStatus.Conflict, PublicationService.NotesChangedMessage), (refused.Status, refused.Error));
        Assert.Same(before, _store.All.Single());

        // Left out, they are not compared.
        Assert.Empty((await PublishAsync()).Publication.Content.Notes);
    }

    /// <summary>Else notes written later would count as published before, and be offered as an update of them.</summary>
    [Theory]
    [InlineData("")]
    [InlineData(" \n")]
    public async Task Blank_notes_count_as_none(string blank)
    {
        _recipes.Add(Stored() with { Notes = blank });

        var publication = (await PublishAsync(choices: Choices(notes: blank))).Publication;

        Assert.Equal((false, string.Empty), (publication.IncludesNotes, publication.Content.Notes));
        _recipes.Add(Stored() with { Notes = "Private" });
        Assert.Equal(RecipeResultStatus.Conflict, (await TryPublishAsync(Choices(notes: blank))).Status);
    }

    [Fact]
    public async Task The_twenty_first_recipe_is_refused_and_the_others_can_still_be_updated()
    {
        AddRecipes(PublicationService.MaxPublications);
        for (var i = 0; i < PublicationService.MaxPublications; i++)
        {
            await PublishAsync($"many-{i}");
        }

        var refused = await TryPublishAsync(Choices());

        Assert.Equal((RecipeResultStatus.LimitReached, PublicationService.FullMessage), (refused.Status, refused.Error));
        await PublishAsync("many-0", Choices(forNewAccounts: true));
        await _unpublishing.RemoveAsync(Me, "many-1", None);
        await PublishAsync();
    }

    /// <summary>In bytes and not characters: "é" is two.</summary>
    [Fact]
    public async Task A_recipe_over_40_000_bytes_is_refused_and_notes_left_out_do_not_count()
    {
        _recipes.Add(Stored() with { Notes = new string('n', 60_000), Description = new string('d', 39_000) });
        await PublishAsync();

        _recipes.Add(Stored() with { Description = new string('é', 20_001) });
        var refused = await TryPublishAsync(Choices());

        Assert.Equal((RecipeResultStatus.LimitReached, PublicationService.TooLargeMessage), (refused.Status, refused.Error));
        Assert.Equal(39_000, _store.All.Single().Content.Description.Length);
    }

    [Fact]
    public async Task Recipes_for_new_accounts_are_refused_past_200_000_bytes_together()
    {
        AddRecipes(6, r => r with { Description = new string('d', 38_000) });
        for (var i = 0; i < 5; i++)
        {
            await PublishAsync($"many-{i}", Choices(forNewAccounts: true));
        }

        var refused = await TryPublishAsync(Choices(forNewAccounts: true), "many-5");

        Assert.Equal((RecipeResultStatus.LimitReached, PublicationService.NewAccountsFullMessage), (refused.Status, refused.Error));

        // The demo has no such limit, and one that is already counted is not counted twice.
        await PublishAsync("many-5");
        await PublishAsync("many-0", Choices(forNewAccounts: true));
    }

    [Fact]
    public async Task What_changed_since_is_told_apart()
    {
        var photo = await SavePhotoAsync(1);
        _recipes.Add(Stored() with { Notes = "First" });
        await PublishAsync(choices: Choices(notes: "First", photo: photo));

        async Task<(bool, bool, bool)> NowAsync()
        {
            var state = Assert.Single(await _publishing.ListAsync(Me, None));
            return (state.Changed, state.NotesChanged, state.PhotoChanged);
        }

        Assert.Equal((false, false, false), await NowAsync());

        // Only what would be public counts.
        var published = Stored();
        _recipes.Add(published with { Rating = 1, Favorite = true, UpdatedAt = "2030-01-01T00:00:00.000Z" });
        Assert.Equal((false, false, false), await NowAsync());

        _recipes.Add(published with { Title = "Other" });
        Assert.Equal((true, false, false), await NowAsync());
        _recipes.Add(published with { Notes = "Private now" });
        Assert.Equal((true, true, false), await NowAsync());
        _recipes.Add(published with { Photo = TestJpeg.Photo(2).Hash });
        Assert.Equal((true, false, true), await NowAsync());
    }

    [Fact]
    public async Task Notes_and_a_picture_that_were_not_chosen_never_count_as_changed()
    {
        await PublishAsync();
        await SavePhotoAsync(1);
        _recipes.Add(Stored() with { Notes = "Private" });

        var state = Assert.Single(await _publishing.ListAsync(Me, None));

        Assert.Equal((false, false, false), (state.Changed, state.NotesChanged, state.PhotoChanged));
    }

    /// <summary>The recipe has a picture again by then, but not the one that was taken away.</summary>
    [Fact]
    public async Task A_picture_exchanged_while_it_is_being_published_does_not_stay_public()
    {
        var shown = await SavePhotoAsync(1);
        _store.Before = async call =>
        {
            if (call == InMemoryPublicationStore.Save)
            {
                _store.Before = null;
                await _removal.RemovePhotoAsync(Me, Id, None);
                await SavePhotoAsync(2);
            }
        };

        var state = await PublishAsync(choices: Choices(photo: shown));

        Assert.Null(state.Publication.Content.Photo);
        Assert.Null(_store.All.Single().Content.Photo);
        Assert.Null(await _publicPhotos.FindAsync(shown, None));
    }

    [Fact]
    public async Task A_newer_picture_published_meanwhile_is_not_taken_back_for_the_older_one()
    {
        var shown = await SavePhotoAsync(1);
        var newer = string.Empty;
        _store.After = async call =>
        {
            if (call == InMemoryPublicationStore.Save)
            {
                _store.After = null;
                newer = await SavePhotoAsync(2);
                await PublishAsync(choices: Choices(photo: newer));
            }
        };

        await PublishAsync(choices: Choices(photo: shown));

        Assert.Equal(newer, _store.All.Single().Content.Photo);
    }

    /// <summary>A publish the store gave up on, landing once its recipe is deleted: nobody checked after it.</summary>
    private async Task PublishLandsLateAsync(string id = Id)
    {
        var publication = (await PublishAsync(id)).Publication;
        await _removal.DeleteAsync(Me, id, None);
        Assert.True(await _store.TrySaveAsync(publication, replaces: null, photo: null, None));
    }

    [Fact]
    public async Task Opening_the_list_takes_back_what_has_no_recipe_any_more_and_nobody_elses()
    {
        AddRecipes(1);
        await PublishAsync("many-0");
        await PublishLandsLateAsync();
        foreach (var sameId in new[] { "many-0", Id })
        {
            Assert.True(await _store.TrySaveAsync(PublicationStoreContract.Make(Other, sameId), replaces: null, photo: null, None));
        }

        var listed = await _publishing.ListAsync(Me, None);

        Assert.Equal("many-0", Assert.Single(listed).Publication.RecipeId);
        Assert.Equal([(Me, "many-0"), (Other, "many-0"), (Other, Id)], _store.All.Select(p => (p.OwnerId, p.RecipeId)).Order());
        Assert.Single(await PublicTitlesAsync());
    }

    [Fact]
    public async Task What_cannot_be_taken_back_is_listed_so_that_the_owner_can_remove_it()
    {
        await PublishLandsLateAsync();
        _store.Before = call => call == InMemoryPublicationStore.Delete
            ? throw new RecipeStoreException(RecipeStoreFailureKind.Throttled, retryAfter: null, activityId: null, new TimeoutException())
            : Task.CompletedTask;

        var left = Assert.Single(await _publishing.ListAsync(Me, None));

        Assert.Equal((Id, true), (left.Publication.RecipeId, left.Changed));
        _store.Before = null;
        Assert.Empty(await _publishing.ListAsync(Me, None));
        Assert.Empty(_store.All);
    }

    /// <summary>A publish the store gave up on, landing once the recipe's picture is removed.</summary>
    private async Task<string> PictureLandsLateAsync()
    {
        var hash = await SavePhotoAsync(1);
        var publication = (await PublishAsync(choices: Choices(photo: hash))).Publication;
        await _removal.RemovePhotoAsync(Me, Id, None);
        var stored = (await _store.GetAsync(Me, Id, None))!;
        var photo = TestJpeg.Photo(1);
        Assert.True(await _store.TrySaveAsync(publication, stored, new PublicPhoto(photo.Hash, photo.Bytes), None));
        return hash;
    }

    [Fact]
    public async Task Opening_the_list_takes_back_the_picture_of_a_recipe_that_has_none()
    {
        var hash = await PictureLandsLateAsync();
        Assert.NotNull(await _publicPhotos.FindAsync(hash, None));

        var state = Assert.Single(await _publishing.ListAsync(Me, None));

        Assert.Equal((null, false, false), (state.Publication.Content.Photo, state.Changed, state.PhotoChanged));
        Assert.Null(_store.All.Single().Content.Photo);
        Assert.Null(await _publicPhotos.FindAsync(hash, None));
        Assert.Single(await PublicTitlesAsync());
    }

    [Fact]
    public async Task A_picture_that_cannot_be_taken_back_is_listed_as_changed()
    {
        var hash = await PictureLandsLateAsync();
        _store.Before = call => call == InMemoryPublicationStore.Save
            ? throw new RecipeStoreException(RecipeStoreFailureKind.Throttled, retryAfter: null, activityId: null, new TimeoutException())
            : Task.CompletedTask;

        var state = Assert.Single(await _publishing.ListAsync(Me, None));

        Assert.Equal((hash, true), (state.Publication.Content.Photo, state.PhotoChanged));
    }

    /// <summary>Its own newer picture is the ordinary "changed since", and an old read is no proof that there is none.</summary>
    [Fact]
    public async Task The_public_picture_stays_while_the_recipe_has_one()
    {
        var hash = await SavePhotoAsync(1);
        await PublishAsync(choices: Choices(photo: hash));

        _recipes.AsReadByGetMany = recipe => recipe with { Photo = null };
        var same = Assert.Single(await _publishing.ListAsync(Me, None));
        _recipes.AsReadByGetMany = null;
        await SavePhotoAsync(2);
        var newer = Assert.Single(await _publishing.ListAsync(Me, None));

        Assert.Equal((hash, false), (same.Publication.Content.Photo, same.PhotoChanged));
        Assert.Equal((hash, true), (newer.Publication.Content.Photo, newer.PhotoChanged));
    }

    /// <summary>Else trouble in the store would take the owner's recipes out of the demo.</summary>
    [Fact]
    public async Task A_recipe_that_could_not_be_read_is_not_taken_for_a_deleted_one()
    {
        await PublishAsync();

        _recipes.AsReadByGetMany = _ => null;
        var state = Assert.Single(await _publishing.ListAsync(Me, None));
        Assert.False(state.Changed);

        // The second look fails: not known to be gone.
        var failure = new RecipeStoreException(RecipeStoreFailureKind.Unavailable, retryAfter: null, activityId: null, new TimeoutException());
        _recipes.BeforeGetForUpdate = (_, _) => throw failure;
        Assert.Single(await _publishing.ListAsync(Me, None));

        _recipes.FailWith = failure;
        await Assert.ThrowsAsync<RecipeStoreException>(() => _publishing.ListAsync(Me, None));
        Assert.Single(_store.All);
    }

    /// <summary>The delete found nothing public to remove, so the publish that finishes after it has to.</summary>
    [Fact]
    public async Task A_recipe_deleted_while_it_is_being_published_does_not_stay_public()
    {
        _store.Before = async call =>
        {
            if (call == InMemoryPublicationStore.Save)
            {
                _store.Before = null;
                await _removal.DeleteAsync(Me, Id, None);
            }
        };

        var result = await TryPublishAsync(Choices());

        Assert.Equal(RecipeResultStatus.NotFound, result.Status);
        Assert.Empty(_store.All);
        Assert.Empty(await PublicTitlesAsync());
    }

    [Fact]
    public async Task A_picture_removed_while_it_is_being_published_does_not_stay_public()
    {
        var photo = await SavePhotoAsync(1);
        _store.Before = async call =>
        {
            if (call == InMemoryPublicationStore.Save)
            {
                _store.Before = null;
                await _removal.RemovePhotoAsync(Me, Id, None);
            }
        };

        var state = await PublishAsync(choices: Choices(photo: photo));

        Assert.Null(state.Publication.Content.Photo);
        Assert.Null(_store.All.Single().Content.Photo);
        Assert.Null(await _publicPhotos.FindAsync(photo, None));
    }
}

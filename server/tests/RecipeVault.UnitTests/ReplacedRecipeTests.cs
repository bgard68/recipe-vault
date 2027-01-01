using System.Reflection;
using System.Text;
using RecipeVault.Application.Account;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The owner's recipes instead of the app's: shown only while they are public, never while they are turned
/// off, and the app's own again as soon as nothing says otherwise.
/// </summary>
public sealed class ReplacedRecipeTests : PublishingTestBase
{
    private const string Chili = "seed-chili";
    private const string Replaced = "Toast instead of seed-chili";
    private const string Off = "- seed-chili";

    private Task<RecipeResult<PublicationState>> TryPublishAsync(PublicationChoices choices, string id = Id) =>
        _publishing.PublishAsync(Me, id, choices, None);

    private static PublicationChoices WithAppPhoto(bool inDemo = true, bool forNewAccounts = false, string? photo = null) =>
        Choices(inDemo, forNewAccounts, photo: photo) with { AppPhoto = true };

    private void AddRecipes(int count, int descriptionLength = 0)
    {
        for (var i = 0; i < count; i++)
        {
            _recipes.Add(InMemoryRecipeRepository.Sample(Me, $"many-{i}") with { Description = new string('d', descriptionLength) });
        }
    }

    private async Task<string> JsonAsync() => Encoding.UTF8.GetString((await _cache.GetAsync(None)).Json.Span);

    private static (RecipeResultStatus, string?, string?) Refused<T>(RecipeResult<T> result) =>
        (result.Status, result.Error, PublicationLimits.CodeOf(result.Error));

    [Fact]
    public async Task With_nothing_linked_the_answer_is_what_it_always_was()
    {
        Assert.Equal("{\"recipes\":[]}", await JsonAsync());

        await PublishAsync();

        var json = await JsonAsync();
        Assert.DoesNotContain("replaces", json, StringComparison.Ordinal);
        Assert.DoesNotContain("appPhoto", json, StringComparison.Ordinal);
        Assert.DoesNotContain("hidden", json, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("unpublish")]
    [InlineData("delete")]
    [InlineData("delete my data")]
    [InlineData("empty setting")]
    [InlineData("another owner")]
    [InlineData("unlink")]
    public async Task The_app_s_recipe_is_replaced_only_while_the_owner_s_is_public(string end)
    {
        await LinkAsync(Chili);
        Assert.Empty(await VisitorSeesAsync());
        await PublishAsync();
        Assert.Equal([Replaced], await VisitorSeesAsync());

        switch (end)
        {
            case "unpublish":
                await _unpublishing.RemoveAsync(Me, Id, None);
                break;
            case "delete":
                await _removal.DeleteAsync(Me, Id, None);
                break;
            case "delete my data":
                await _removal.DeleteUserDataAsync(Me, UserDataParts.Recipes, None);
                break;
            case "empty setting":
                _configured = "";
                break;
            case "another owner":
                _configured = "user-2";
                break;
            default:
                await ChangeLinksAsync(new BuiltInLinkChange(Chili) { Unlink = true });
                break;
        }

        Assert.Equal(end == "unlink" ? ["Toast"] : [], await VisitorSeesAsync());
    }

    [Theory]
    [InlineData("")]
    [InlineData("user-2")]
    public async Task What_is_turned_off_is_back_with_another_setting_and_off_again_with_the_first(string setting)
    {
        await TurnOffAsync(Chili);
        Assert.Equal([Off], await VisitorSeesAsync());

        _configured = setting;
        Assert.Empty(await VisitorSeesAsync());

        _configured = Me;
        Assert.Equal([Off], await VisitorSeesAsync());
    }

    [Fact]
    public async Task Off_is_one_write_and_outlives_the_copy()
    {
        await LinkAsync(Chili);
        var hash = await SavePhotoAsync(1);
        await PublishAsync(choices: Choices(photo: hash));
        Assert.NotNull(await _publicPhotos.FindAsync(hash, None));
        var saves = _linkStore.CallsOf(InMemoryBuiltInLinkStore.Save);

        await TurnOffAsync(Chili);

        Assert.Equal(saves + 1, _linkStore.CallsOf(InMemoryBuiltInLinkStore.Save));
        Assert.Equal([Off], await VisitorSeesAsync());
        Assert.Null(await _publicPhotos.FindAsync(hash, None));
        Assert.Empty(_store.All);

        await _removal.DeleteAsync(Me, Id, None);
        Assert.Equal([Off], await VisitorSeesAsync());
    }

    [Theory]
    [InlineData(RecipeStoreFailureKind.Throttled)]
    [InlineData(RecipeStoreFailureKind.Unavailable)]
    public async Task Off_holds_when_its_second_step_fails_and_the_same_request_finishes_it(RecipeStoreFailureKind kind)
    {
        await LinkAsync(Chili);
        var hash = await SavePhotoAsync(1);
        await PublishAsync(choices: Choices(photo: hash));
        _store.Before = FailOn(InMemoryPublicationStore.Delete, kind);

        // Never "throttled", which would say that nothing was done.
        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => TurnOffAsync(Chili));

        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.Single(_store.All);
        Assert.Equal([Off], await VisitorSeesAsync());
        Assert.Null(await _publicPhotos.FindAsync(hash, None));

        _store.Before = null;
        await TurnOffAsync(Chili);
        Assert.Empty(_store.All);
    }

    [Fact]
    public async Task A_visitor_s_load_that_cannot_read_the_links_fails_and_shows_nothing_hidden()
    {
        await LinkAsync(Chili);
        await PublishAsync();
        _store.Before = FailOn(InMemoryPublicationStore.Delete);
        await Assert.ThrowsAsync<RecipeStoreException>(() => TurnOffAsync(Chili));
        _linkStore.Before = FailOn(InMemoryBuiltInLinkStore.Get);

        await Assert.ThrowsAsync<RecipeStoreException>(VisitorSeesAsync);

        _linkStore.Before = null;
        _clock.Advance(PublicRecipeCache.RetryDelay);
        Assert.Equal([Off], await VisitorSeesAsync());
    }

    [Fact]
    public async Task On_shows_the_owner_s_version_in_one_request_and_not_before_it_is_there()
    {
        await LinkAsync(Chili);
        await PublishAsync();
        await TurnOffAsync(Chili);
        IReadOnlyList<string>? between = null;
        _linkStore.Before = async call =>
        {
            if (call == InMemoryBuiltInLinkStore.Save)
            {
                _linkStore.Before = null;
                between = await VisitorSeesAsync();
            }
        };

        await PublishAsync();

        Assert.Equal([Off], between);
        Assert.Equal([Replaced], await VisitorSeesAsync());
    }

    [Fact]
    public async Task On_whose_last_step_fails_shows_nothing_and_the_same_request_finishes_it()
    {
        await LinkAsync(Chili);
        await TurnOffAsync(Chili);
        _linkStore.Before = FailOn(InMemoryBuiltInLinkStore.Save, RecipeStoreFailureKind.Throttled);

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => PublishAsync());

        Assert.Equal(RecipeStoreFailureKind.Unavailable, error.Kind);
        Assert.Equal([Off], await VisitorSeesAsync());
        _linkStore.Before = null;
        await PublishAsync();
        Assert.Equal([Replaced], await VisitorSeesAsync());
    }

    [Fact]
    public async Task Publishing_for_new_accounts_only_does_not_turn_it_on()
    {
        await LinkAsync(Chili);
        await TurnOffAsync(Chili);

        await PublishAsync(choices: Choices(inDemo: false, forNewAccounts: true));

        Assert.Equal(["Toast for new accounts", Off], await VisitorSeesAsync());
    }

    [Fact]
    public async Task Turning_it_on_without_a_public_copy_shows_the_app_s_version()
    {
        await LinkAsync(Chili);
        await TurnOffAsync(Chili);

        await ChangeLinksAsync(new BuiltInLinkChange(Chili) { Hidden = false });

        Assert.Empty(await VisitorSeesAsync());
        Assert.Equal(Id, _linkStore.Stored!.Links[Chili].RecipeId);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Off_leaves_new_accounts_what_they_get_with_its_photo(bool failsFirst)
    {
        await LinkAsync(Chili);
        var hash = await SavePhotoAsync(1);
        var before = (await PublishAsync(choices: Choices(forNewAccounts: true, photo: hash))).Publication;
        if (failsFirst)
        {
            _store.Before = FailOn(InMemoryPublicationStore.Save);
            await Assert.ThrowsAsync<RecipeStoreException>(() => TurnOffAsync(Chili));
            _store.Before = null;
            Assert.True(_store.All.Single().InDemo);
            Assert.Equal(["Toast for new accounts", Off], await VisitorSeesAsync());
        }

        await TurnOffAsync(Chili);

        var after = _store.All.Single();
        Assert.Equal((false, true, before.PublicId, hash), (after.InDemo, after.ForNewAccounts, after.PublicId, after.Content.Photo));
        Assert.NotNull(await _publicPhotos.FindAsync(hash, None));
        Assert.Equal(["Toast for new accounts", Off], await VisitorSeesAsync());
    }

    [Fact]
    public async Task Delete_my_data_forgets_every_off_also_while_the_setting_is_empty_and_nobody_else_s()
    {
        await LinkAsync(Chili);
        await TurnOffAsync(Chili);
        await _removal.DeleteUserDataAsync("user-2", UserDataParts.Recipes, None);
        await _removal.DeleteUserDataAsync(Me, UserDataParts.MealPlan, None);
        Assert.Equal([Off], await VisitorSeesAsync());
        _configured = "";

        await _removal.DeleteUserDataAsync(Me, UserDataParts.Recipes, None);

        Assert.Null(_linkStore.Stored);
        _configured = Me;
        Assert.Empty(await VisitorSeesAsync());
    }

    /// <summary>The link is all that keeps this recipe out of the demo, so it must not go first.</summary>
    [Theory]
    [InlineData(InMemoryBuiltInLinkStore.Get)]
    [InlineData(InMemoryBuiltInLinkStore.Delete)]
    public async Task A_delete_my_data_that_fails_half_way_shows_nothing_hidden_and_is_finished_by_the_same_call(string failing)
    {
        await LinkAsync(Chili);
        await PublishAsync();
        _store.Before = FailOn(InMemoryPublicationStore.Delete);
        await Assert.ThrowsAsync<RecipeStoreException>(() => TurnOffAsync(Chili));
        await Assert.ThrowsAsync<RecipeStoreException>(() => _removal.DeleteUserDataAsync(Me, UserDataParts.Recipes, None));
        Assert.Equal([Off], await VisitorSeesAsync());
        _store.Before = null;
        _linkStore.Before = FailOn(failing);
        await Assert.ThrowsAsync<RecipeStoreException>(() => _removal.DeleteUserDataAsync(Me, UserDataParts.Recipes, None));
        _linkStore.Before = null;
        Assert.DoesNotContain("Toast", string.Join(',', await VisitorSeesAsync()), StringComparison.Ordinal);

        await _removal.DeleteUserDataAsync(Me, UserDataParts.Recipes, None);

        Assert.Empty(_store.All);
        Assert.Null(_linkStore.Stored);
    }

    [Fact]
    public async Task Places_keep_the_content_the_photo_and_the_dates()
    {
        var hash = await SavePhotoAsync(1);
        var before = (await PublishAsync(choices: Choices(photo: hash))).Publication;
        _clock.Advance(TimeSpan.FromDays(1));
        _recipes.Add(Stored() with { Title = "Not public yet" });

        var result = await _publishing.ChangePlacesAsync(Me, Id, inDemo: false, forNewAccounts: true, None);

        Assert.Equal((RecipeResultStatus.Ok, true), (result.Status, result.Value!.Changed));
        var after = _store.All.Single();
        Assert.Equal(before with { InDemo = false, ForNewAccounts = true, Content = after.Content }, after);
        Assert.True(before.Content.Says(after.Content));
        Assert.Equal(hash, (await _publicPhotos.FindAsync(hash, None))!.Hash);
    }

    [Fact]
    public async Task Places_of_nothing_public_or_no_place_are_refused()
    {
        Assert.Equal(RecipeResultStatus.NotFound, (await _publishing.ChangePlacesAsync(Me, Id, true, false, None)).Status);
        Assert.Equal(RecipeResultStatus.NotFound, (await _publishing.ChangePlacesAsync(Me, "gone", true, false, None)).Status);
        await PublishAsync();

        var none = await _publishing.ChangePlacesAsync(Me, Id, inDemo: false, forNewAccounts: false, None);

        Assert.Equal((RecipeResultStatus.Invalid, PublicationService.NoPlaceMessage), (none.Status, none.Error));
        Assert.True(_store.All.Single().InDemo);
    }

    /// <summary>A page opened before the recipe was turned off still says that it is in the demo.</summary>
    [Fact]
    public async Task Places_do_not_turn_on_what_is_off()
    {
        await LinkAsync(Chili);
        await PublishAsync(choices: Choices(forNewAccounts: true));
        await TurnOffAsync(Chili);

        await _publishing.ChangePlacesAsync(Me, Id, inDemo: true, forNewAccounts: true, None);

        Assert.Equal(["Toast for new accounts", Off], await VisitorSeesAsync());
    }

    [Theory]
    [InlineData("update")]
    [InlineData("unpublish")]
    [InlineData("delete")]
    public async Task Places_changed_beside_another_request_lose_nothing_of_it(string other)
    {
        await PublishAsync();
        _store.Before = async call =>
        {
            if (call == InMemoryPublicationStore.Save)
            {
                _store.Before = null;
                switch (other)
                {
                    case "update":
                        _recipes.Add(Stored() with { Title = "Better toast" });
                        await PublishAsync(choices: Choices(photo: await SavePhotoAsync(1)));
                        break;
                    case "unpublish":
                        await _unpublishing.RemoveAsync(Me, Id, None);
                        break;
                    default:
                        await _removal.DeleteAsync(Me, Id, None);
                        break;
                }
            }
        };

        var result = await _publishing.ChangePlacesAsync(Me, Id, inDemo: true, forNewAccounts: true, None);

        if (other != "update")
        {
            Assert.Equal(RecipeResultStatus.NotFound, result.Status);
            Assert.Empty(_store.All);
            return;
        }

        var stored = _store.All.Single();
        Assert.Equal(("Better toast", true, TestJpeg.Photo(1).Hash), (stored.Content.Title, stored.ForNewAccounts, stored.Content.Photo));
    }

    [Fact]
    public async Task The_app_s_photo_goes_with_a_copy_that_still_has_it()
    {
        var copied = await SavePhotoAsync(1);
        await ChangeLinksAsync(new BuiltInLinkChange(Chili) { RecipeId = Id, CopiedPhoto = copied });

        var state = await PublishAsync(choices: WithAppPhoto());

        Assert.Equal((true, null), (state.Publication.AppPhoto, state.Publication.Content.Photo));
        Assert.Equal((false, false), (state.Changed, state.PhotoChanged));
        Assert.Contains("\"replaces\":\"seed-chili\",\"appPhoto\":true", await JsonAsync(), StringComparison.Ordinal);

        // Another picture is the owner's own: it has to be looked at first.
        await SavePhotoAsync(2);
        var now = Assert.Single(await _publishing.ListAsync(Me, None));
        Assert.Equal((true, false, true), (now.Changed, now.NotesChanged, now.PhotoChanged));
        var refused = await TryPublishAsync(WithAppPhoto());
        Assert.Equal((RecipeResultStatus.Conflict, PublicationService.PhotoChangedMessage), (refused.Status, refused.Error));
    }

    [Fact]
    public async Task Only_for_new_accounts_the_app_s_photo_says_whose_it_is()
    {
        var copied = await SavePhotoAsync(1);
        await ChangeLinksAsync(new BuiltInLinkChange(Chili) { RecipeId = Id, CopiedPhoto = copied });

        await PublishAsync(choices: WithAppPhoto(inDemo: false, forNewAccounts: true));
        var json = await JsonAsync();
        Assert.Contains("\"appPhoto\":true,\"appPhotoOf\":\"seed-chili\"", json, StringComparison.Ordinal);
        Assert.DoesNotContain("replaces", json, StringComparison.Ordinal);

        // In the demo "replaces" says it, and without the app's photo there is nothing to say.
        await PublishAsync(choices: WithAppPhoto(forNewAccounts: true));
        Assert.DoesNotContain("appPhotoOf", await JsonAsync(), StringComparison.Ordinal);
        await PublishAsync(choices: Choices(inDemo: false, forNewAccounts: true));
        Assert.DoesNotContain("appPhoto", await JsonAsync(), StringComparison.Ordinal);
    }

    /// <summary>"Off" is only about the demo: what new accounts get is still listed, and needs its photo.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Turned_off_one_with_the_app_s_photo_is_listed_only_if_new_accounts_get_it(bool forNewAccounts)
    {
        var copied = await SavePhotoAsync(1);
        await ChangeLinksAsync(new BuiltInLinkChange(Chili) { RecipeId = Id, CopiedPhoto = copied });
        await PublishAsync(choices: WithAppPhoto(forNewAccounts: forNewAccounts));

        await TurnOffAsync(Chili);

        Assert.Equal(forNewAccounts ? ["Toast for new accounts", Off] : [Off], await VisitorSeesAsync());
        Assert.Equal(forNewAccounts, (await JsonAsync()).Contains("\"appPhotoOf\":\"seed-chili\"", StringComparison.Ordinal));
    }

    /// <summary>Found by reflection, so a limit added later is covered without a change here.</summary>
    [Fact]
    public void Every_limit_s_message_has_a_code()
    {
        var messages = typeof(PublicationLimits).GetFields(BindingFlags.Public | BindingFlags.Static)
            .Where(field => field.FieldType == typeof(string))
            .ToDictionary(field => field.Name, field => PublicationLimits.CodeOf((string?)field.GetValue(null)));

        Assert.Equal(6, messages.Count);
        Assert.DoesNotContain(messages, message => message.Value is null);
        Assert.Null(PublicationLimits.CodeOf("Something else."));
        Assert.Null(PublicationLimits.CodeOf(null));
    }

    [Fact]
    public async Task The_app_s_photo_needs_a_link_and_no_other_photo()
    {
        var hash = await SavePhotoAsync(1);

        var both = await TryPublishAsync(WithAppPhoto(photo: hash));
        var unlinked = await TryPublishAsync(WithAppPhoto());
        await LinkAsync(Chili);
        var unknown = await TryPublishAsync(WithAppPhoto());

        Assert.Equal((RecipeResultStatus.Invalid, PublicationService.TwoPhotosMessage), (both.Status, both.Error));
        Assert.Equal((RecipeResultStatus.Invalid, PublicationService.NoAppPhotoMessage), (unlinked.Status, unlinked.Error));
        Assert.Equal((RecipeResultStatus.Conflict, PublicationService.PhotoChangedMessage), (unknown.Status, unknown.Error));
        Assert.Empty(_store.All);
    }

    /// <summary>A sample of the account shows the app's photo by its id; a recipe of another id without one shows none.</summary>
    [Fact]
    public async Task A_sample_itself_has_the_app_s_photo_while_it_has_none_of_its_own()
    {
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, Chili, "Chili"));
        await LinkAsync(Chili, Chili);
        await LinkAsync("seed-soup");
        Assert.Equal(RecipeResultStatus.Conflict, (await TryPublishAsync(WithAppPhoto())).Status);

        await PublishAsync(Chili, WithAppPhoto());
        await SavePhotoAsync(1, Chili);

        Assert.True(Assert.Single(await _publishing.ListAsync(Me, None)).PhotoChanged);
    }

    [Fact]
    public async Task The_fifty_first_recipe_is_refused_with_its_code()
    {
        Assert.Equal(50, PublicationService.MaxPublications);
        AddRecipes(50);
        for (var i = 0; i < 50; i++)
        {
            await PublishAsync($"many-{i}");
        }

        Assert.Equal((RecipeResultStatus.LimitReached, PublicationLimits.FullMessage, "recipes"), Refused(await TryPublishAsync(Choices())));
    }

    [Fact]
    public async Task New_accounts_get_twenty_recipes_by_either_request()
    {
        AddRecipes(20);
        for (var i = 0; i < 20; i++)
        {
            await PublishAsync($"many-{i}", Choices(forNewAccounts: true));
        }

        var limit = (RecipeResultStatus.LimitReached, PublicationLimits.NewAccountsCountMessage, "newAccounts");
        Assert.Equal(limit, Refused(await TryPublishAsync(Choices(forNewAccounts: true))));
        await PublishAsync();
        Assert.Equal(limit, Refused(await _publishing.ChangePlacesAsync(Me, Id, inDemo: true, forNewAccounts: true, None)));

        // One that they get already is not one more.
        Assert.Equal(RecipeResultStatus.Ok, (await _publishing.ChangePlacesAsync(Me, "many-0", false, true, None)).Status);
        Assert.Equal(RecipeResultStatus.Ok, (await _publishing.ChangePlacesAsync(Me, "many-0", true, false, None)).Status);
        Assert.Equal(RecipeResultStatus.Ok, (await _publishing.ChangePlacesAsync(Me, Id, true, true, None)).Status);
    }

    [Fact]
    public async Task Twenty_photos_of_the_owner_s_own_can_be_public_and_the_app_s_do_not_count()
    {
        AddRecipes(20);
        for (var i = 0; i < 20; i++)
        {
            await PublishAsync($"many-{i}", Choices(photo: await SavePhotoAsync(i + 1, $"many-{i}")));
        }

        var own = await SavePhotoAsync(30);
        Assert.Equal(
            (RecipeResultStatus.LimitReached, PublicationLimits.PhotosFullMessage, "photos"), Refused(await TryPublishAsync(Choices(photo: own))));
        Assert.StartsWith("20 of your own photos are in the demo, the most there can be.", PublicationLimits.PhotosFullMessage, StringComparison.Ordinal);

        await ChangeLinksAsync(new BuiltInLinkChange(Chili) { RecipeId = Id, CopiedPhoto = own });
        await PublishAsync(choices: WithAppPhoto());

        // One instead of another is not one more.
        await PublishAsync("many-0", Choices(photo: await SavePhotoAsync(31, "many-0")));
    }

    [Fact]
    public async Task All_recipes_together_have_400_000_bytes_and_what_gets_no_bigger_is_never_refused()
    {
        AddRecipes(10, descriptionLength: 39_000);
        for (var i = 0; i < 10; i++)
        {
            await PublishAsync($"many-{i}");
        }

        _recipes.Add(Stored() with { Description = new string('d', 20_000) });
        Assert.Equal((RecipeResultStatus.LimitReached, PublicationLimits.TotalFullMessage, "total"), Refused(await TryPublishAsync(Choices())));

        // Over the limit by requests at the same moment, as a soft limit allows.
        var content = PublicRecipeContent.From(Stored(), includeNotes: false, includePhoto: false);
        var made = PublicationStoreContract.Make(Me) with { Content = content };
        Assert.True(await _store.TrySaveAsync(made, replaces: null, photo: null, None));
        _recipes.Add(Stored() with { Description = new string('e', 20_000) });
        await PublishAsync();
        _recipes.Add(Stored() with { Description = new string('e', 20_001) });
        Assert.Equal("total", Refused(await TryPublishAsync(Choices())).Item3);
    }

    /// <summary>Found exactly by the size of the recipe itself, so the test does not repeat the sum.</summary>
    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    public async Task A_recipe_of_exactly_40_000_bytes_is_public_and_one_byte_more_is_not(int over)
    {
        _recipes.Add(Stored() with { Description = string.Empty });
        var empty = PublicRecipeContent.From(Stored(), includeNotes: false, includePhoto: false).SizeInBytes();
        _recipes.Add(Stored() with { Description = new string('d', 40_000 - empty + over) });

        var result = await TryPublishAsync(Choices());

        Assert.Equal(over == 0 ? null : "recipeSize", Refused(result).Item3);
        Assert.Equal(over == 0 ? RecipeResultStatus.Ok : RecipeResultStatus.LimitReached, result.Status);
    }
}

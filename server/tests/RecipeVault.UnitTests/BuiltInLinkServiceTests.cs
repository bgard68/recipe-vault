using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>The in-memory fake against <see cref="BuiltInLinkStoreContract"/>.</summary>
public sealed class InMemoryBuiltInLinkStoreContractTests : BuiltInLinkStoreContract
{
    protected override IBuiltInLinkStore Store { get; } = new InMemoryBuiltInLinkStore();
}

/// <summary>Changing the links: what is refused, what other requests do meanwhile, and what a failure leaves.</summary>
public sealed class BuiltInLinkServiceTests : PublishingTestBase
{
    private const string Chili = "seed-chili";
    private const string Soup = "seed-soup";
    private const string Hash = "0123456789abcdef";

    public BuiltInLinkServiceTests() => _recipes.Add(InMemoryRecipeRepository.Sample(Me, "r-2", "Tea"));

    private async Task<(RecipeResultStatus Status, string? Error)> TryAsync(params BuiltInLinkChange[] changes)
    {
        var result = await _links.ChangeAsync(Me, changes, None);
        return (result.Status, result.Error);
    }

    private BuiltInLink Link(string id) => _linkStore.Stored!.Links[id];

    [Fact]
    public async Task What_a_change_leaves_out_stays_and_keep_both_adds()
    {
        await ChangeLinksAsync(new BuiltInLinkChange(Chili) { RecipeId = Id, CopiedPhoto = Hash, KeepBoth = ["r-2"] });
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, "r-3"));
        await ChangeLinksAsync(new BuiltInLinkChange(Chili) { KeepBoth = ["r-3", "r-2"] });
        var all = await ChangeLinksAsync(new BuiltInLinkChange(Chili) { Hidden = true }, new BuiltInLinkChange(Soup) { RecipeId = "r-2" });

        Assert.Equal([Chili, Soup], all.Keys.Order(StringComparer.Ordinal));
        Assert.Equal((Id, true, Hash), (Link(Chili).RecipeId, Link(Chili).Hidden, Link(Chili).CopiedPhoto));
        Assert.Equal(["r-2", "r-3"], Link(Chili).KeepBoth);
        Assert.Equal(all.Keys, (await _links.ListAsync(Me, None)).Keys);
    }

    [Fact]
    public async Task An_entry_that_says_nothing_is_removed()
    {
        await LinkAsync(Chili);
        await TurnOffAsync(Chili);
        await ChangeLinksAsync(new BuiltInLinkChange(Chili) { Unlink = true });
        Assert.Equal((null, true), (Link(Chili).RecipeId, Link(Chili).Hidden));

        await ChangeLinksAsync(new BuiltInLinkChange(Chili) { Hidden = false });

        Assert.Empty(_linkStore.Stored!.Links);
    }

    [Fact]
    public async Task The_same_request_again_writes_nothing()
    {
        BuiltInLinkChange[] changes = [new(Chili) { RecipeId = Id, Hidden = true, CopiedPhoto = Hash, KeepBoth = ["r-2"] }];
        await ChangeLinksAsync(changes);

        await ChangeLinksAsync(changes);

        Assert.Equal(1, _linkStore.CallsOf(InMemoryBuiltInLinkStore.Save));
    }

    [Theory]
    [InlineData("")]
    [InlineData("seed-")]
    [InlineData("chili")]
    [InlineData("seed-Chili")]
    [InlineData("seed-chili\n")]
    [InlineData("seed-ch\0li")]
    [InlineData("seed-chilí")]
    [InlineData("seed-pub-0123456789abcdef")]
    [InlineData("__proto__")]
    [InlineData("seed-__proto__")]
    public async Task An_id_that_no_recipe_of_the_app_can_have_is_refused(string id)
    {
        Assert.Equal(
            (RecipeResultStatus.Invalid, BuiltInLinkRules.InvalidChangesMessage), await TryAsync(new BuiltInLinkChange(id) { Hidden = true }));
        Assert.Equal(0, _linkStore.CallsOf(InMemoryBuiltInLinkStore.Get));
    }

    [Fact]
    public async Task Requests_at_the_edge_of_the_rules_pass_and_past_it_do_not()
    {
        var longest = "seed-" + new string('a', 60);
        var many = Enumerable.Range(0, 20).Select(i => $"many-{i}").ToList();
        many.ForEach(id => _recipes.Add(InMemoryRecipeRepository.Sample(Me, id)));
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, new string('r', 100)));
        await ChangeLinksAsync(new BuiltInLinkChange(longest) { Hidden = true });
        await ChangeLinksAsync(new BuiltInLinkChange(longest) { RecipeId = new string('r', 100) });
        await ChangeLinksAsync(new BuiltInLinkChange(longest) { KeepBoth = many });

        BuiltInLinkChange[][] refused =
        [
            [],
            [new(longest + "a") { Hidden = true }],
            [new(Chili) { RecipeId = new string('r', 101) }],
            [new(Chili) { RecipeId = "" }],
            [new(Chili) { RecipeId = "r\u0001" }],
            [new(Chili) { RecipeId = Id, Unlink = true }],
            [new(Chili) { KeepBoth = ["r\n1"] }],
            [new(Chili) { KeepBoth = [.. many, "r-2"] }],
            [new(Chili) { CopiedPhoto = "0123456789ABCDEF" }],
            [new(Chili) { CopiedPhoto = Hash + "0" }],
            [new(Chili) { Hidden = true }, new(Chili) { Hidden = false }],
            [.. Enumerable.Range(0, 101).Select(i => new BuiltInLinkChange($"seed-{i}") { Hidden = true })],
        ];
        foreach (var changes in refused)
        {
            Assert.Equal((RecipeResultStatus.Invalid, BuiltInLinkRules.InvalidChangesMessage), await TryAsync(changes));
        }

        // Each request is within the rules, but together they are not.
        Assert.Equal(
            (RecipeResultStatus.Invalid, BuiltInLinkRules.TooManyKeptMessage), await TryAsync(new BuiltInLinkChange(longest) { KeepBoth = ["r-2"] }));
        await ChangeLinksAsync([.. Enumerable.Range(0, 99).Select(i => new BuiltInLinkChange($"seed-{i}") { Hidden = true })]);
        Assert.Equal((RecipeResultStatus.Invalid, BuiltInLinkRules.TooManyLinksMessage), await TryAsync(new BuiltInLinkChange(Chili) { Hidden = true }));
        Assert.Equal(100, _linkStore.Stored!.Links.Count);
    }

    /// <summary>More ids than the repository may be asked for at once, the unknown one last.</summary>
    [Fact]
    public async Task A_recipe_that_is_not_the_user_s_is_not_found_and_nothing_is_changed()
    {
        _recipes.Add(InMemoryRecipeRepository.Sample("user-2", "theirs"));
        var many = Enumerable.Range(0, 120).Select(i => $"many-{i}").ToList();
        many.ForEach(id => _recipes.Add(InMemoryRecipeRepository.Sample(Me, id)));
        var changes = many.Chunk(20).Select((ids, i) => new BuiltInLinkChange($"seed-{i}") { KeepBoth = ids }).ToList();

        Assert.Equal(RecipeResultStatus.NotFound, (await TryAsync(new BuiltInLinkChange(Chili) { RecipeId = "theirs" })).Status);
        Assert.Equal(
            RecipeResultStatus.NotFound, (await TryAsync([.. changes, new BuiltInLinkChange(Chili) { KeepBoth = ["theirs"] }])).Status);

        Assert.Null(_linkStore.Stored);
        await ChangeLinksAsync([.. changes]);
    }

    [Fact]
    public async Task A_link_is_one_to_one()
    {
        await LinkAsync(Chili);

        Assert.Equal(
            (RecipeResultStatus.Conflict, BuiltInLinkService.StandsForAnotherMessage),
            await TryAsync(new BuiltInLinkChange(Soup) { RecipeId = Id }));
        Assert.Equal(
            (RecipeResultStatus.Conflict, BuiltInLinkService.HasAnotherCopyMessage),
            await TryAsync(new BuiltInLinkChange(Soup) { Hidden = true }, new BuiltInLinkChange(Chili) { RecipeId = "r-2" }));
        Assert.Equal(
            (RecipeResultStatus.Conflict, BuiltInLinkService.StandsForAnotherMessage),
            await TryAsync(new BuiltInLinkChange(Soup) { RecipeId = "r-2" }, new BuiltInLinkChange("seed-dip") { RecipeId = "r-2" }));

        // All or none.
        Assert.Equal([Chili], _linkStore.Stored!.Links.Keys);

        // Given up in the same request, it is free.
        await ChangeLinksAsync(new BuiltInLinkChange(Chili) { Unlink = true }, new BuiltInLinkChange(Soup) { RecipeId = Id });
        Assert.Equal([Soup], _linkStore.Stored!.Links.Keys);
    }

    [Fact]
    public async Task A_link_to_a_deleted_recipe_is_replaced()
    {
        await LinkAsync(Chili);
        await _removal.DeleteAsync(Me, Id, None);

        await LinkAsync(Chili, "r-2");

        Assert.Equal("r-2", Link(Chili).RecipeId);
    }

    [Fact]
    public async Task Two_requests_at_once_are_both_kept()
    {
        // The second runs whole when the first has read the links and is about to save.
        _linkStore.Before = async call =>
        {
            if (call == InMemoryBuiltInLinkStore.Save)
            {
                _linkStore.Before = null;
                await ChangeLinksAsync(new BuiltInLinkChange(Chili) { CopiedPhoto = Hash }, new BuiltInLinkChange(Soup) { Hidden = true });
            }
        };

        var all = await ChangeLinksAsync(new BuiltInLinkChange(Chili) { RecipeId = Id });

        Assert.Equal([Chili, Soup], all.Keys.Order(StringComparer.Ordinal));
        Assert.Equal((Id, Hash, true), (Link(Chili).RecipeId, Link(Chili).CopiedPhoto, Link(Soup).Hidden));
    }

    /// <summary>The rules are looked at again on what the other request left.</summary>
    [Fact]
    public async Task Two_requests_at_once_cannot_link_one_recipe_twice()
    {
        _linkStore.Before = async call =>
        {
            if (call == InMemoryBuiltInLinkStore.Save)
            {
                _linkStore.Before = null;
                await LinkAsync(Soup);
            }
        };

        Assert.Equal(RecipeResultStatus.Conflict, (await TryAsync(new BuiltInLinkChange(Chili) { RecipeId = Id })).Status);

        Assert.Equal([Soup], _linkStore.Stored!.Links.Keys);
    }

    [Fact]
    public async Task Links_that_others_keep_changing_are_unavailable_after_five_tries()
    {
        var other = 0;
        _linkStore.Before = async call =>
        {
            if (call == InMemoryBuiltInLinkStore.Save)
            {
                var mine = _linkStore.Before;
                _linkStore.Before = null;
                await TurnOffAsync($"seed-{other++}");
                _linkStore.Before = mine;
            }
        };

        var error = await Assert.ThrowsAsync<RecipeStoreException>(() => TryAsync(new BuiltInLinkChange(Chili) { RecipeId = Id }));

        Assert.Equal((RecipeStoreFailureKind.Unavailable, 5), (error.Kind, other));
        Assert.DoesNotContain(Chili, _linkStore.Stored!.Links.Keys);
    }

    [Fact]
    public async Task The_links_of_an_owner_before_count_as_none_and_are_replaced_whole()
    {
        await LinkAsync(Chili);
        await TurnOffAsync(Soup);
        _configured = "user-2";

        Assert.Empty(await _links.ListAsync("user-2", None));
        Assert.Empty(await VisitorSeesAsync());
        Assert.Equal(RecipeResultStatus.Ok, (await _links.ChangeAsync("user-2", [new("seed-dip") { Hidden = true }], None)).Status);

        Assert.Equal("user-2", _linkStore.Stored!.OwnerId);
        Assert.Equal(["seed-dip"], _linkStore.Stored.Links.Keys);
        Assert.Equal(["- seed-dip"], await VisitorSeesAsync());
    }

    /// <summary>A write the store gave up on, landing after a visitor had loaded the list again.</summary>
    [Fact]
    public async Task An_off_that_lands_late_reaches_visitors_with_the_next_request()
    {
        _linkStore.Before = FailOn(InMemoryBuiltInLinkStore.Save);
        await Assert.ThrowsAsync<RecipeStoreException>(() => TurnOffAsync(Chili));
        _linkStore.Before = null;
        Assert.Empty(await VisitorSeesAsync());

        // Without a copy, so that there is no publication whose end would reach visitors as well.
        var off = new Dictionary<string, BuiltInLink> { [Chili] = new(RecipeId: null, Hidden: true, CopiedPhoto: null, []) };
        Assert.True(await _linkStore.TrySaveAsync(new BuiltInLinks(Me, off), replaces: null, None));
        Assert.Empty(await VisitorSeesAsync());

        await TurnOffAsync(Chili);

        Assert.Equal(["- " + Chili], await VisitorSeesAsync());
    }

    /// <summary>"Off" whose second step failed: only the link keeps the recipe out, so the recipe goes before it does.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Taking_the_link_from_a_hidden_recipe_never_shows_it(bool unlink)
    {
        await LinkAsync(Chili);
        await PublishAsync();
        _store.Before = FailOn(InMemoryPublicationStore.Delete);
        await Assert.ThrowsAsync<RecipeStoreException>(() => TurnOffAsync(Chili));
        var letGo = unlink ? new BuiltInLinkChange(Chili) { Unlink = true } : new BuiltInLinkChange(Chili) { RecipeId = "r-2" };
        if (!unlink)
        {
            // Deleted straight from the store, so that its publication is left behind.
            await _recipes.DeleteAsync(Me, Id, None);
        }

        await Assert.ThrowsAsync<RecipeStoreException>(() => ChangeLinksAsync(letGo));
        Assert.Equal(["- " + Chili], await VisitorSeesAsync());

        _store.Before = null;
        await ChangeLinksAsync(letGo);

        Assert.Empty(_store.All);
        Assert.Equal(["- " + Chili], await VisitorSeesAsync());
    }

    /// <summary>The note of a photo says nothing about "off", and by the time it is saved the recipe may be on.</summary>
    [Fact]
    public async Task Another_change_does_not_take_out_a_recipe_turned_on_at_the_same_moment()
    {
        await LinkAsync(Chili);
        await TurnOffAsync(Chili);
        _linkStore.After = async call =>
        {
            if (call == InMemoryBuiltInLinkStore.Save)
            {
                _linkStore.After = null;
                await PublishAsync();
            }
        };

        await ChangeLinksAsync(new BuiltInLinkChange(Chili) { CopiedPhoto = Hash });

        Assert.Equal(["Toast instead of " + Chili], await VisitorSeesAsync());
    }

    /// <summary>"Off" saves the link and then ends what is public. In between, the owner turned it on again elsewhere.</summary>
    [Fact]
    public async Task A_slow_off_does_not_take_out_a_recipe_that_was_turned_on_after_it()
    {
        await LinkAsync(Chili);
        await PublishAsync();
        _linkStore.After = async call =>
        {
            if (call == InMemoryBuiltInLinkStore.Save)
            {
                _linkStore.After = null;
                await PublishAsync();
            }
        };

        await TurnOffAsync(Chili);

        Assert.Equal(["Toast instead of " + Chili], await VisitorSeesAsync());
    }

    [Fact]
    public async Task A_public_recipe_linked_to_a_hidden_one_is_ended_too()
    {
        await TurnOffAsync(Chili);
        await PublishAsync();
        Assert.Equal(["Toast", "- " + Chili], await VisitorSeesAsync());

        await LinkAsync(Chili);

        Assert.Equal(["- " + Chili], await VisitorSeesAsync());
        Assert.Empty(_store.All);
    }
}

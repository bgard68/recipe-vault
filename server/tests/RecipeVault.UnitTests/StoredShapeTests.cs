using System.Text.Json.Nodes;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;
using Xunit;
using static RecipeVault.Tests.StoredDocumentFixtures;

namespace RecipeVault.UnitTests;

/// <summary>The local-file stores, in a temporary folder, against <see cref="StoredShapeListContract"/>, and their files.</summary>
public sealed class LocalFileStoredShapeTests : StoredShapeListContract, IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-shape-" + Guid.NewGuid().ToString("N"));
    private readonly LocalFileRecipeRepository _recipes;
    private readonly LocalFileUserDocumentStore _documents;
    private readonly LocalFileRecipeShareStore _shares;

    public LocalFileStoredShapeTests()
    {
        Directory.CreateDirectory(_directory);
        var path = Path.Combine(_directory, "recipes.json");
        _recipes = new LocalFileRecipeRepository(path);
        _documents = new LocalFileUserDocumentStore(path);
        _shares = new LocalFileRecipeShareStore(path, TimeProvider.System);
    }

    protected override IRecipeRepository Recipes => _recipes;

    protected override IRecipePageReader Pages => new OffsetRecipePages(_recipes);

    protected override IUserDocumentStore Documents => _documents;

    protected override IRecipeShareStore Shares => _shares;

    public void Dispose()
    {
        _recipes.Dispose();
        _documents.Dispose();
        _shares.Dispose();
        Directory.Delete(_directory, recursive: true);
    }

    protected override async Task PutRecipeAsync(JsonObject recipe)
    {
        var all = await RowsAsync(_recipes.FilePath);
        if (all.FirstOrDefault(r => IsRecipe(r!, (string)recipe["userId"]!, (string)recipe["id"]!)) is { } old)
        {
            all.Remove(old);
        }

        all.Add(recipe.DeepClone());
        await File.WriteAllTextAsync(_recipes.FilePath, all.ToJsonString());
    }

    protected override async Task<JsonObject> StoredRecipeAsync(string userId, string id) =>
        (await RowsAsync(_recipes.FilePath)).Single(r => IsRecipe(r!, userId, id))!.AsObject();

    protected override async Task PutDocumentAsync(string userId, string kind, JsonObject content)
    {
        var all = await RowsAsync(_documents.FilePath);
        all.Add(new JsonObject
        {
            ["userId"] = userId, ["kind"] = kind, ["version"] = "\"v1\"", ["content"] = content.DeepClone(), [Extra] = "around",
        });
        await File.WriteAllTextAsync(_documents.FilePath, all.ToJsonString());
    }

    protected override async Task<JsonObject> StoredDocumentAsync(string userId, string kind) =>
        (await RowsAsync(_documents.FilePath)).Single(d => (string)d!["userId"]! == userId && (string)d["kind"]! == kind)!.AsObject();

    protected override Task PutShareAsync(RecipeShare share, string withoutInRecord, string withoutInLookup)
    {
        var record = new JsonObject
        {
            ["userId"] = share.UserId, ["recipeId"] = share.RecipeId, ["tokenHash"] = share.TokenHash, ["recipeCreatedAt"] = share.RecipeCreatedAt,
        };
        record.Remove(withoutInRecord);
        var lookup = new JsonObject { ["tokenHash"] = share.TokenHash, ["userId"] = share.UserId, ["recipeId"] = share.RecipeId };
        lookup.Remove(withoutInLookup == "owner" ? "userId" : withoutInLookup);
        var file = new JsonObject
        {
            ["shares"] = new JsonArray(new JsonObject { ["share"] = record, ["version"] = "v1" }),
            ["lookups"] = new JsonArray(lookup),
        };
        return File.WriteAllTextAsync(_shares.FilePath, file.ToJsonString());
    }

    private static bool IsRecipe(JsonNode row, string userId, string id) => (string?)row["userId"] == userId && (string?)row["id"] == id;

    private static async Task<JsonArray> RowsAsync(string path) =>
        File.Exists(path) ? JsonNode.Parse(await File.ReadAllTextAsync(path))!.AsArray() : [];

    /// <summary>
    /// Every write rewrites the whole file, so here a write for one recipe could lose what a newer
    /// version kept for another. In Cosmos DB those are documents of their own that nothing touches.
    /// </summary>
    [Fact]
    public async Task Writes_for_one_user_keep_the_unknown_fields_of_everyone_elses_documents()
    {
        await PutDocumentAsync("other", Plan, NewerPlan());
        var shares = Parse($$"""
            {
              "shares": [{ "share": { "userId": "other", "recipeId": "r-1", "tokenHash": "h", "recipeCreatedAt": "c", "{{Extra}}": 1 }, "version": "v1", "{{Extra}}": 2 }],
              "lookups": [{ "tokenHash": "h", "userId": "other", "recipeId": "r-1", "{{Extra}}": 3 }],
              "{{Extra}}": 4
            }
            """);
        await File.WriteAllTextAsync(_shares.FilePath, shares.ToJsonString());

        await _documents.TryCreateAsync("me", List, Domain.Kitchen.ShoppingList.Empty, None);
        await PutRecipeAsync(PlainRecipe("me", "r-1"));
        var sharing = new RecipeSharingService(_recipes, _shares);
        Assert.Equal(ShareLinkStatus.Created, (await sharing.TurnOnAsync("me", "r-1", None)).Status);
        await sharing.TurnOffAsync("me", "r-1", None);

        Assert.True(SameJson(NewerPlan(), (await StoredDocumentAsync("other", Plan))["content"]));
        Assert.True(SameJson(shares, JsonNode.Parse(await File.ReadAllTextAsync(_shares.FilePath))));
    }

    /// <summary>The blank of the store's own lookup row: without it the recipe id would be null, which its type rules out.</summary>
    [Fact]
    public async Task A_lookup_row_without_its_recipe_id_reads_as_a_blank_one()
    {
        await PutShareAsync(new RecipeShare("u", "r-1", "h", "2025-01-01T00:00:00.000Z"), "", "recipeId");

        Assert.Equal(new ShareLookup("h", "u", ""), await _shares.GetLookupAsync("h", None));
    }

    /// <summary>
    /// A file edited by hand holds accents as they are and the app writes them escaped. That is no
    /// change to the recipe, so an edit begun before the file was rewritten must still be saved.
    /// </summary>
    [Fact]
    public async Task Rewriting_the_file_does_not_change_the_version_of_a_newer_recipe()
    {
        var byHand = NewerRecipe("u", "r-1").ToJsonString(new() { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping });
        Assert.Contains("brûlée", byHand, StringComparison.Ordinal);
        await File.WriteAllTextAsync(_recipes.FilePath, $"[{byHand}]");
        var before = (await _recipes.GetForUpdateAsync("u", "r-1", None))!;

        await Service.CreateAsync("other", new RecipeInput(Title: "Rewrites the file"), None);

        Assert.Equal(before.Version, (await _recipes.GetForUpdateAsync("u", "r-1", None))!.Version);
    }

    /// <summary>
    /// The recipe itself is small, so only its unknown fields can bring the check on: without them
    /// neither the size of this recipe nor the total would show that there is no room.
    /// </summary>
    [Fact]
    public async Task Growth_of_a_small_recipe_with_large_unknown_fields_is_refused_when_there_is_no_room()
    {
        var newer = NewerRecipe("u", "small");
        newer[Extra] = new string('n', RecipeStorageLimit.UncheckedRecipeBytes);
        await PutRecipeAsync(newer);
        var filler = PlainRecipe("u", "filler");
        filler[Extra] = new string('n', RecipeStorageLimit.MaxBytesPerUser - RecipeStorageLimit.UncheckedRecipeBytes);
        await PutRecipeAsync(filler);

        Assert.Equal(RecipeResultStatus.LimitReached, (await Service.UpdateAsync("u", "small", new RecipeInput(Notes: "More."), None)).Status);

        // An edit that adds nothing is always allowed, and so is every edit once there is room.
        Assert.Equal(RecipeResultStatus.Ok, (await Service.UpdateAsync("u", "small", new RecipeInput(Favorite: true), None)).Status);
        await Service.DeleteAsync("u", "filler", None);
        Assert.Equal(RecipeResultStatus.Ok, (await Service.UpdateAsync("u", "small", new RecipeInput(Notes: "More."), None)).Status);
    }
}

/// <summary>
/// The Cosmos DB stores' own code against <see cref="StoredShapeContract"/>, over documents in this
/// process; CosmosStoredShapeTests runs the same and the lists on the emulator.
/// </summary>
public sealed class CosmosStoredShapeWithoutEmulatorTests : StoredShapeContract, IDisposable
{
    private readonly InProcessCosmosDatabase _database = new();

    protected override IRecipeRepository Recipes => new CosmosRecipeRepository(_database.Container, TimeProvider.System);

    protected override IUserDocumentStore Documents => new CosmosUserDocumentStore(_database.Container);

    protected override IRecipeShareStore Shares => new CosmosRecipeShareStore(_database.Container);

    public void Dispose() => _database.Dispose();

    protected override Task PutRecipeAsync(JsonObject recipe) => PutAsync(recipe);

    protected override Task<JsonObject> StoredRecipeAsync(string userId, string id) => Task.FromResult(_database.Find(userId, id)!);

    protected override Task PutDocumentAsync(string userId, string kind, JsonObject content) =>
        PutAsync(CosmosDocuments.UserDocument(userId, kind, content));

    protected override Task<JsonObject> StoredDocumentAsync(string userId, string kind) =>
        Task.FromResult(_database.Find(userId, "userdoc-" + kind)!);

    protected override async Task PutShareAsync(RecipeShare share, string withoutInRecord, string withoutInLookup)
    {
        await PutAsync(CosmosDocuments.ShareRecord(share, withoutInRecord));
        await PutAsync(CosmosDocuments.ShareLookup(share, withoutInLookup));
    }

    private Task PutAsync(JsonObject document)
    {
        _database.Put(document);
        return Task.CompletedTask;
    }

    /// <summary>
    /// A new link is a new thing, so its record starts afresh: what a newer version kept about the
    /// old link (say, when it ends) is not true of this one.
    /// </summary>
    [Fact]
    public async Task A_new_link_does_not_take_over_the_unknown_fields_of_the_one_it_replaces()
    {
        await PutRecipeAsync(PlainRecipe("u", "r-1"));
        var record = CosmosDocuments.ShareRecord(new RecipeShare("u", "r-1", ShareToken.Hash("old"), "2025-01-01T00:00:00.000Z"));
        record[Extra] = "about the old link";
        await PutAsync(record);

        var made = await new RecipeSharingService(Recipes, Shares).TurnOnAsync("u", "r-1", None);

        Assert.Equal("Toast", (await new SharedRecipeReader(Recipes, Shares).ReadAsync(made.Token, None))!.Title);
        Assert.False(Assert.Single(_database.OfType("u", "share")).ContainsKey(Extra));
    }

    /// <summary>
    /// The one write between the read and the replace that a replace cannot see by reading: the
    /// database's own <c>If-Match</c> refuses it, as before.
    /// </summary>
    [Fact]
    public async Task Of_two_edits_of_one_version_at_once_exactly_one_is_saved()
    {
        await PutRecipeAsync(NewerRecipe("u", "r-1"));
        var read = (await Recipes.GetForUpdateAsync("u", "r-1", None))!;

        var outcomes = await Task.WhenAll(Enumerable.Range(0, 8)
            .Select(i => Task.Run(() => Recipes.ReplaceAsync(read.Recipe with { Title = $"Writer {i}" }, read.Version, None))));

        var winner = Assert.Single(Enumerable.Range(0, 8), i => outcomes[i].Status == ReplaceStatus.Replaced);
        Assert.Equal($"Writer {winner}", (string)(await StoredRecipeAsync("u", "r-1"))["title"]!);
    }
}

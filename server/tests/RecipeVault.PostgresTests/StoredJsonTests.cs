using System.Text.Json;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Sharing;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.StoredForm;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// The JSON of every document beside the recipes, written out by hand: names, order, what is left out, and
/// what a document without its fields reads as. Both stores hold documents in this form, and a copy goes from
/// one to the other, so a change here is a change to what is stored. Cosmos DB's own form of the pictures is
/// in <see cref="CosmosStoredJsonTests"/>. Needs no database.
/// </summary>
public sealed class StoredJsonTests
{
    private const string HashOfR1 = "a5fa777a3dc67268caea6eea038ba14177e360dba84e1db44e738dbae137e7ef";
    private const string PublicationId = "publication-07c6c8d03b38a962f1f4d9f648c814b885120f97ed23f4dea45e8a37423023a3";
    private const string BlankContent =
        """{"title":"Untitled recipe","description":"","category":"Dinner","difficulty":"Medium","prepTime":10,"cookTime":20,"servings":4,"tags":[],"ingredients":[],"steps":[],"notes":""}""";

    private static readonly DateTimeOffset Created = new(2026, 3, 4, 5, 6, 7, 890, TimeSpan.Zero);

    private static readonly PublicRecipeContent Content = new(
        "Crème <b>", "Good", "Dessert", "Easy", 1, 2, 3, ["quick"], [new SharedIngredient("i-1", "2", "cups", "milk")], ["Stir."], "Cold", "https://example.com/", "abc");

    private static readonly Publication Published = new("owner", "r-1", "p-1", InDemo: true, ForNewAccounts: false, IncludesNotes: true, "2026-01-02", Content);

    private static readonly ShareLookup Lookup = new("hash", "u", "r-1");

    private static readonly IdempotencyRecord Key = new("idem-1", "u", "create", "rh", IdempotencyRecord.Pending, Created, Created.AddSeconds(1));

    private static readonly BuiltInLinks Links = new("owner", new Dictionary<string, BuiltInLink>
    {
        ["seed-chili"] = new("r-1", Hidden: false, "abc", ["r-2"]),
        ["seed-soup"] = new(null, Hidden: true, null, []),
    });

    private static readonly JsonElement Kept = JsonSerializer.Deserialize<JsonElement>("""{"id":"r-1","title":"Toast","later":1}""");

    private static readonly Dictionary<string, StoredJsonCase> Cases = new()
    {
        ["samples marker"] = StoredJsonCase.Plain(
            SamplesMarker.For("u", "2026-01-02"),
            """{"id":"samples-marker","userId":"u","docType":"samples-marker","seededAt":"2026-01-02"}"""),
        ["key, pending"] = StoredJsonCase.Plain(
            IdempotencyDocument.From(Key),
            """{"id":"idem-1","userId":"u","docType":"idempotency","ttl":86400,"operation":"create","requestHash":"rh","status":"pending","createdAt":"2026-03-04T05:06:07.89+00:00","updatedAt":"2026-03-04T05:06:08.89+00:00"}"""),
        ["key, completed"] = StoredJsonCase.Plain(
            IdempotencyDocument.From(Key with { Status = IdempotencyRecord.Completed, ResponseStatus = 201, RecipeIds = ["r-1", "r-2"] }),
            """{"id":"idem-1","userId":"u","docType":"idempotency","ttl":86400,"operation":"create","requestHash":"rh","status":"completed","createdAt":"2026-03-04T05:06:07.89+00:00","updatedAt":"2026-03-04T05:06:08.89+00:00","responseStatus":201,"recipeIds":["r-1","r-2"]}"""),
        ["user document"] = StoredJsonCase.Kept(
            new UserDocumentRecord<MealPlan>(
                UserDocumentRecord.IdFor("plan"), "u", UserDocumentRecord.UserDocumentDocType, new MealPlan([new MealPlanEntry("e-1", "2026-12-24", "r-1", "Soup", 4)])),
            """{"id":"userdoc-plan","userId":"u","docType":"user-document","content":{"entries":[{"id":"e-1","date":"2026-12-24","recipeId":"r-1","title":"Soup","servings":4}]}}"""),
        ["share"] = StoredJsonCase.Kept(
            new ShareDocument(ShareIds.RecordId("r-1"), "u", ShareDocument.ShareDocType, "r-1", "hash", "2026-01-02"),
            $$"""{"id":"share-{{HashOfR1}}","userId":"u","docType":"share","recipeId":"r-1","tokenHash":"hash","recipeCreatedAt":"2026-01-02"}""",
            """{"id":"","userId":"","docType":"","recipeId":"","tokenHash":"","recipeCreatedAt":""}"""),
        ["lookup, pending"] = StoredJsonCase.Kept(
            LookupDocument.From(Lookup, ttl: 600),
            """{"id":"share-lookup","userId":"share:hash","docType":"share-lookup","ownerId":"u","recipeId":"r-1","ttl":600}""",
            """{"id":"","userId":"","docType":"","ownerId":"","recipeId":""}"""),
        ["lookup, confirmed"] = StoredJsonCase.Kept(
            LookupDocument.From(Lookup, ttl: null),
            """{"id":"share-lookup","userId":"share:hash","docType":"share-lookup","ownerId":"u","recipeId":"r-1"}"""),
        ["publication"] = StoredJsonCase.Kept(
            PublicationDocument.From(PublicationIds.RecordId("owner", "r-1"), Published),
            $$$"""{"id":"{{{PublicationId}}}","userId":"public:recipes","docType":"publication","ownerId":"owner","recipeId":"r-1","publicId":"p-1","inDemo":true,"forNewAccounts":false,"includesNotes":true,"publishedAt":"2026-01-02","content":{"title":"Cr\u00E8me \u003Cb\u003E","description":"Good","category":"Dessert","difficulty":"Easy","prepTime":1,"cookTime":2,"servings":3,"tags":["quick"],"ingredients":[{"id":"i-1","amount":"2","unit":"cups","item":"milk"}],"steps":["Stir."],"notes":"Cold","sourceUrl":"https://example.com/","photo":"abc"}}""",
            $$"""{"id":"","userId":"","docType":"","ownerId":"","recipeId":"","publicId":"","inDemo":false,"forNewAccounts":false,"includesNotes":false,"publishedAt":"","content":{{BlankContent}}}"""),
        ["publication with the app's photo"] = StoredJsonCase.Kept(
            PublicationDocument.From("publication-x", Published with { AppPhoto = true, Content = (PublicRecipeContent)StoredDefaults.Of(typeof(PublicRecipeContent))! }),
            $$"""{"id":"publication-x","userId":"public:recipes","docType":"publication","ownerId":"owner","recipeId":"r-1","publicId":"p-1","inDemo":true,"forNewAccounts":false,"includesNotes":true,"publishedAt":"2026-01-02","content":{{BlankContent}},"appPhoto":true}"""),
        ["built-in links"] = StoredJsonCase.Kept(
            BuiltInLinksDocument.From(Links, before: null),
            """{"id":"publication-builtins","userId":"public:recipes","docType":"builtin-links","ownerId":"owner","links":{"seed-chili":{"recipeId":"r-1","hidden":false,"copiedPhoto":"abc","keepBoth":["r-2"]},"seed-soup":{"hidden":true}}}""",
            """{"id":"","userId":"","docType":"","ownerId":"","links":{}}"""),
        ["deleted header"] = StoredJsonCase.Kept(
            new DeletedHeaderDocument("deleted-x", "u", DeletedDocTypes.Header, "r-1", "Toast", "2026-01-02", 12, "abc", DeletedDocTypes.KeptTtl),
            """{"id":"deleted-x","userId":"u","docType":"deleted-recipe","recipeId":"r-1","title":"Toast","deletedAt":"2026-01-02","bytes":12,"photoHash":"abc","ttl":2592000}""",
            """{"id":"","userId":"","docType":"","recipeId":"","title":"Untitled recipe","deletedAt":"1970-01-01T00:00:00.000Z","bytes":0,"ttl":2592000}"""),
        ["deleted body"] = StoredJsonCase.Kept(
            new DeletedBodyDocument("deleted-x-body", "u", DeletedDocTypes.Body, Kept, DeletedDocTypes.KeptTtl),
            """{"id":"deleted-x-body","userId":"u","docType":"deleted-body","recipe":{"id":"r-1","title":"Toast","later":1},"ttl":2592000}""",
            """{"id":"","userId":"","docType":"","recipe":{},"ttl":2592000}"""),
        ["restored marker"] = StoredJsonCase.Kept(
            new DeletedMarkerDocument("deleted-x", "u", DeletedDocTypes.Marker, "r-2", NewId: true, DeletedDocTypes.MarkerTtl),
            """{"id":"deleted-x","userId":"u","docType":"deleted-restored","recipeId":"r-2","newId":true,"ttl":86400}""",
            """{"id":"","userId":"","docType":"","recipeId":"","newId":false,"ttl":86400}"""),
        ["deleted photo in PostgreSQL"] = StoredJsonCase.Kept(
            new DeletedPhotoRecord("deleted-x-photo", "u", DeletedDocTypes.Photo, "abc", DeletedDocTypes.KeptTtl),
            """{"id":"deleted-x-photo","userId":"u","docType":"deleted-photo","hash":"abc","ttl":2592000}""",
            """{"id":"","userId":"","docType":"","hash":"","ttl":2592000}"""),
    };

    public static TheoryData<string> All => [.. Cases.Keys];

    public static TheoryData<string> WithBlanks => [.. Cases.Where(c => c.Value.Blank is not null).Select(c => c.Key)];

    public static TheoryData<string> WithUnknown => [.. Cases.Where(c => c.Value.ReadAndWrite is not null).Select(c => c.Key)];

    [Theory]
    [MemberData(nameof(All))]
    public void Each_is_stored_exactly_so(string name) => Cases[name].AssertWritten();

    [Theory]
    [MemberData(nameof(WithBlanks))]
    public void One_without_its_fields_reads_as_exactly_this(string name) => Cases[name].AssertBlank();

    [Theory]
    [MemberData(nameof(WithUnknown))]
    public void One_read_and_written_again_is_the_same_text_also_with_a_field_of_a_newer_version(string name) =>
        Cases[name].AssertReadAndWrittenAgain();

    [Fact]
    public void The_pictures_rows_in_PostgreSQL_are_stored_exactly_so()
    {
        var own = PhotoRecord.Write("u", "r-1", "abc", [1, 2, 3]);
        var published = PublicPhotoRecord.Write("publication-x", new PublicPhoto("abc", new byte[] { 1, 2, 3 }));

        Assert.Equal(("photo-" + HashOfR1, "photo"), (own.Id, own.DocType));
        Assert.Equal($$"""{"id":"photo-{{HashOfR1}}","userId":"u","docType":"photo","recipeId":"r-1","hash":"abc"}""", own.Body);
        Assert.Equal(("publication-x-photo", "publication-photo"), (published.Id, published.DocType));
        Assert.Equal("""{"id":"publication-x-photo","userId":"public:recipes","docType":"publication-photo","hash":"abc"}""", published.Body);
    }

    [Theory]
    [InlineData("samples-marker")]
    [InlineData("idem-")]
    [InlineData("userdoc-")]
    [InlineData("share-")]
    [InlineData("photo-")]
    [InlineData("publication-")]
    [InlineData("deleted-")]
    public void No_recipe_may_have_an_id_that_starts_as_another_documents_does(string start)
    {
        Assert.True(ReservedIds.IsReserved(start + "x"));
        Assert.False(ReservedIds.IsReserved("x" + start));
    }
}

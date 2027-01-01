using RecipeVault.Application.Publishing;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.StoredForm;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// As <see cref="StoredJsonTests"/>, for the one thing Cosmos DB holds in a form of its own: a picture is in
/// the JSON, as base64, where PostgreSQL has it in a column. The only file of these tests that names the
/// Cosmos DB code, so it goes when that does; here because only this project sees those types.
/// </summary>
public sealed class CosmosStoredJsonTests
{
    private const string HashOfR1 = "a5fa777a3dc67268caea6eea038ba14177e360dba84e1db44e738dbae137e7ef";

    private static readonly Dictionary<string, StoredJsonCase> Cases = new()
    {
        ["photo in Cosmos DB"] = StoredJsonCase.Kept(
            new PhotoDocument(CosmosRecipePhotoStore.RecordId("r-1"), "u", PhotoDocument.PhotoDocType, "r-1", "abc", [1, 2, 3]),
            $$"""{"id":"photo-{{HashOfR1}}","userId":"u","docType":"photo","recipeId":"r-1","hash":"abc","data":"AQID"}""",
            """{"id":"","userId":"","docType":"","recipeId":"","hash":"","data":""}"""),
        ["public photo in Cosmos DB"] = StoredJsonCase.Kept(
            new PublicPhotoDocument(CosmosPublicationStore.PhotoId("publication-x"), Publication.Partition, PublicPhotoDocument.PhotoDocType, "abc", [1, 2, 3]),
            """{"id":"publication-x-photo","userId":"public:recipes","docType":"publication-photo","hash":"abc","data":"AQID"}""",
            """{"id":"","userId":"","docType":"","hash":"","data":""}"""),
        ["deleted photo in Cosmos DB"] = StoredJsonCase.Kept(
            new DeletedPhotoDocument("deleted-x-photo", "u", DeletedDocTypes.Photo, "abc", [1, 2, 3], DeletedDocTypes.KeptTtl),
            """{"id":"deleted-x-photo","userId":"u","docType":"deleted-photo","hash":"abc","data":"AQID","ttl":2592000}""",
            """{"id":"","userId":"","docType":"","hash":"","data":"","ttl":2592000}"""),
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
}

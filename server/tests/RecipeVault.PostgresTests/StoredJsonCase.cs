using System.Text.Json;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.StoredForm;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>One kind of document and its JSON, written out by hand.</summary>
/// <param name="Written">As the stores write it.</param>
/// <param name="Json">As it has to be.</param>
/// <param name="Blank">What one without any field reads as, written again.</param>
/// <param name="ReadAndWrite">Null for a kind that the stores read without regard to unknown fields.</param>
internal sealed record StoredJsonCase(string Written, string Json, string? Blank, Func<string, string>? ReadAndWrite)
{
    private const string Later = ""","later":{"a":[1,null],"b":"\u00E8"}}""";

    public static StoredJsonCase Plain<T>(T document, string json)
        where T : class =>
        new(JsonSerializer.Serialize(document, RecipeJson.Options), json, null, null);

    public static StoredJsonCase Kept<T>(T document, string json, string? blank = null)
        where T : class =>
        new(
            JsonSerializer.Serialize(document, RecipeJson.Options),
            json,
            blank,
            text => JsonSerializer.Serialize(JsonSerializer.Deserialize<StoredDocument<T>>(text, RecipeJson.Options), RecipeJson.Options));

    public void AssertWritten() => Assert.Equal(Json, Written);

    public void AssertBlank() => Assert.Equal(Blank, ReadAndWrite!("{}"));

    public void AssertReadAndWrittenAgain()
    {
        Assert.Equal(Json, ReadAndWrite!(Json));
        Assert.Equal(Json[..^1] + Later, ReadAndWrite!(Json[..^1] + Later));
    }
}

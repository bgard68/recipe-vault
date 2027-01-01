using System.Text.Json;

namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>The recipe's document as it was, also the fields this version does not know, without what Cosmos DB adds.</summary>
internal sealed record DeletedBodyDocument(string Id, string UserId, string DocType, JsonElement Recipe, int Ttl) : IStoredBlank
{
    public static object Blank => new DeletedBodyDocument(
        Id: "", UserId: "", DocType: "", Recipe: JsonSerializer.SerializeToElement(new Dictionary<string, string>()), Ttl: DeletedDocTypes.KeptTtl);
}

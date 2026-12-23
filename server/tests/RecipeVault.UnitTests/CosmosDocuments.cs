using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using RecipeVault.Application.Sharing;

namespace RecipeVault.Tests;

/// <summary>The documents beside the recipes as Cosmos DB holds them, by hand, for the tests of documents other versions wrote.</summary>
internal static class CosmosDocuments
{
    /// <summary>A meal plan or shopping list, with a field of a newer version around the content.</summary>
    public static JsonObject UserDocument(string userId, string kind, JsonObject content) => new()
    {
        ["id"] = "userdoc-" + kind,
        ["userId"] = userId,
        ["docType"] = "user-document",
        ["content"] = content.DeepClone(),
        [StoredDocumentFixtures.Extra] = "around",
    };

    public static JsonObject ShareRecord(RecipeShare share, string without = "")
    {
        var record = new JsonObject
        {
            ["id"] = "share-" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(share.RecipeId))),
            ["userId"] = share.UserId,
            ["docType"] = "share",
            ["recipeId"] = share.RecipeId,
            ["tokenHash"] = share.TokenHash,
            ["recipeCreatedAt"] = share.RecipeCreatedAt,
        };
        record.Remove(without);
        return record;
    }

    /// <summary>The lookup of the share's link; <paramref name="without"/> is <c>recipeId</c> or <c>owner</c>.</summary>
    public static JsonObject ShareLookup(RecipeShare share, string without = "")
    {
        var lookup = new JsonObject
        {
            ["id"] = "share-lookup",
            ["userId"] = "share:" + share.TokenHash,
            ["docType"] = "share-lookup",
            ["ownerId"] = share.UserId,
            ["recipeId"] = share.RecipeId,
        };
        lookup.Remove(without == "owner" ? "ownerId" : without);
        return lookup;
    }
}

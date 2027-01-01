using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using RecipeVault.Application.Publishing;

namespace RecipeVault.DataCopyTests;

/// <summary>
/// Documents of every kind as the app stores them in Cosmos DB, written by hand from docs/DATABASE.md so that
/// nothing in them comes from the tool. All of it is made up.
/// </summary>
internal static class MadeUpData
{
    public const string Ann = "ann-4f1c";
    public const string Bob = "bob-77aa";
    public const string Pancakes = "recipe-pancakes";

    public static readonly string Link = new('a', 64);
    public static readonly string PendingLink = new('b', 64);
    public static readonly string DeletedId = "deleted-" + new string('c', 64);
    public static readonly string RestoredId = "deleted-" + new string('d', 64);

    public static string PublicationId => "publication-" + Hash($"{Ann.Length}:{Ann}{Pancakes}");

    /// <summary>All fourteen kinds, two users, two links and what is public.</summary>
    public static void Fill(FakeCosmos cosmos)
    {
        foreach (var (document, age) in All())
        {
            cosmos.Put(document, age);
        }
    }

    public static IEnumerable<(JsonObject Document, TimeSpan Age)> All()
    {
        yield return (Recipe(Ann, Pancakes, "Ann's secret pancakes"), TimeSpan.FromDays(3));
        yield return (Photo(Ann, Pancakes, Bytes(40_000, 1)), TimeSpan.FromDays(2));
        yield return (Document(Ann, "userdoc-meal-plan", "user-document", new JsonObject
        {
            ["content"] = JsonNode.Parse("""{ "entries": [ { "id": "meal-1", "date": "2026-12-24", "recipeId": "recipe-pancakes", "title": "Ann's secret pancakes", "servings": 4 } ] }"""),
        }), default);
        yield return (Document(Ann, "userdoc-shopping-list", "user-document", new JsonObject
        {
            ["content"] = JsonNode.Parse("""{ "items": [ { "id": "item-1", "amount": "2.50", "unit": "g", "item": "secret flour", "checked": false, "sources": [] } ] }"""),
        }), default);
        yield return (Document(Ann, "samples-marker", "samples-marker", new JsonObject { ["seededAt"] = "2026-12-01T10:00:00.000Z" }), default);
        yield return (KeyRecord(Ann, "1"), TimeSpan.FromHours(3));
        yield return (ShareRecord(Ann, Pancakes, Link), default);
        yield return (ShareLookup(Link, Ann, Pancakes, ttl: null), default);
        yield return (ShareLookup(PendingLink, Ann, Pancakes, ttl: 3600), TimeSpan.FromMinutes(20));
        foreach (var document in Deleted(Ann, DeletedId, "recipe-gone", Bytes(5_000, 2)))
        {
            yield return (document, TimeSpan.FromDays(10));
        }

        yield return (Document(Ann, RestoredId, "deleted-restored", new JsonObject
        {
            ["recipeId"] = Pancakes, ["newId"] = false, ["ttl"] = 86_400,
        }), TimeSpan.FromHours(1));
        yield return (PublicationOf(Ann, Pancakes, Bytes(3_000, 3)), default);
        yield return (PublicPhoto(PublicationId, Bytes(3_000, 3)), default);
        yield return (Document(Application.Publishing.Publication.Partition, "publication-builtins", "builtin-links", new JsonObject
        {
            ["ownerId"] = Ann,
            ["links"] = JsonNode.Parse("""{ "seed-chili": { "recipeId": "recipe-pancakes", "hidden": false, "keepBoth": ["recipe-2"] } }"""),
        }), default);

        // More than one page, and a text with everything that is easily damaged on the way.
        for (var i = 0; i < 45; i++)
        {
            yield return (Recipe(Bob, $"bobs-{i:00}", $"Bob's own dish {i}"), default);
        }
    }

    public static JsonObject Recipe(string userId, string id, string title, string updatedAt = "2026-12-20T08:00:00.000Z") => new()
    {
        ["id"] = id,
        ["userId"] = userId,
        ["title"] = title,
        ["description"] = "A\u0000B, Crème brûlée \U0001F370 <b>&amp;</b> \u2028 \"quoted\" back\\slash",
        ["category"] = "Dessert",
        ["difficulty"] = "Easy",
        ["prepTime"] = 10,
        ["cookTime"] = 20,
        ["servings"] = 4,
        ["rating"] = 5,
        ["favorite"] = true,
        ["tags"] = new JsonArray("sweet", "\U0001F95E"),
        ["ingredients"] = JsonNode.Parse("""[ { "id": "i-1", "amount": "1/2", "unit": "cup", "item": "secret flour", "fromNewerVersion": 2.50 } ]"""),
        ["steps"] = new JsonArray("Mix.", "Bake."),
        ["notes"] = "Only for the family.",
        ["createdAt"] = "2026-12-01T08:00:00.000Z",
        ["updatedAt"] = updatedAt,
        ["fromNewerVersion"] = JsonNode.Parse("""{ "list": [1, 2.5, null, 1e3], "on": true }"""),
    };

    public static JsonObject Photo(string userId, string recipeId, byte[] jpeg) => Document(userId, "photo-" + Hash(recipeId), "photo", new JsonObject
    {
        ["recipeId"] = recipeId, ["hash"] = ShortHash(jpeg), ["data"] = Convert.ToBase64String(jpeg),
    });

    public static JsonObject KeyRecord(string userId, string key) => Document(userId, "idem-" + Hash(key), "idempotency", new JsonObject
    {
        ["ttl"] = 86_400,
        ["operation"] = "create",
        ["requestHash"] = Hash("request " + key),
        ["status"] = "completed",
        ["createdAt"] = "2027-01-01T09:00:00+00:00",
        ["updatedAt"] = "2027-01-01T09:00:00+00:00",
        ["responseStatus"] = 201,
        ["recipeIds"] = new JsonArray(Pancakes),
    });

    public static JsonObject ShareRecord(string userId, string recipeId, string tokenHash) => Document(userId, "share-" + Hash(recipeId), "share", new JsonObject
    {
        ["recipeId"] = recipeId, ["tokenHash"] = tokenHash, ["recipeCreatedAt"] = "2026-12-01T08:00:00.000Z",
    });

    public static JsonObject ShareLookup(string tokenHash, string ownerId, string recipeId, int? ttl)
    {
        var lookup = Document("share:" + tokenHash, "share-lookup", "share-lookup", new JsonObject { ["ownerId"] = ownerId, ["recipeId"] = recipeId });
        if (ttl is not null)
        {
            lookup["ttl"] = ttl;
        }

        return lookup;
    }

    public static IEnumerable<JsonObject> Deleted(string userId, string deletedId, string recipeId, byte[] jpeg)
    {
        yield return Document(userId, deletedId, "deleted-recipe", new JsonObject
        {
            ["recipeId"] = recipeId,
            ["title"] = "Ann's thrown away soup",
            ["deletedAt"] = "2026-12-22T12:00:00.000Z",
            ["bytes"] = 1234,
            ["photoHash"] = ShortHash(jpeg),
            ["ttl"] = 2_592_000,
        });
        yield return Document(userId, deletedId + "-body", "deleted-body", new JsonObject
        {
            ["recipe"] = Recipe(userId, recipeId, "Ann's thrown away soup"), ["ttl"] = 2_592_000,
        });
        yield return Document(userId, deletedId + "-photo", "deleted-photo", new JsonObject
        {
            ["hash"] = ShortHash(jpeg), ["data"] = Convert.ToBase64String(jpeg), ["ttl"] = 2_592_000,
        });
    }

    public static JsonObject PublicationOf(string ownerId, string recipeId, byte[] jpeg) => Document(
        Application.Publishing.Publication.Partition, PublicationId, "publication", new JsonObject
        {
            ["ownerId"] = ownerId,
            ["recipeId"] = recipeId,
            ["publicId"] = "seed-pub-0123456789abcdef",
            ["inDemo"] = true,
            ["forNewAccounts"] = false,
            ["includesNotes"] = false,
            ["publishedAt"] = "2026-12-30T08:00:00.000Z",
            ["content"] = new JsonObject
            {
                ["title"] = "Public pancakes",
                ["description"] = "",
                ["category"] = "Dessert",
                ["difficulty"] = "Easy",
                ["prepTime"] = 10,
                ["cookTime"] = 20,
                ["servings"] = 4,
                ["tags"] = new JsonArray(),
                ["ingredients"] = new JsonArray(),
                ["steps"] = new JsonArray("Mix."),
                ["notes"] = "",
                ["photo"] = ShortHash(jpeg),
            },
        });

    public static JsonObject PublicPhoto(string publicationId, byte[] jpeg) => Document(
        Application.Publishing.Publication.Partition, publicationId + "-photo", "publication-photo", new JsonObject
        {
            ["hash"] = ShortHash(jpeg), ["data"] = Convert.ToBase64String(jpeg),
        });

    public static JsonObject Document(string partition, string id, string docType, JsonObject rest)
    {
        var document = new JsonObject { ["id"] = id, ["userId"] = partition, ["docType"] = docType };
        foreach (var (name, value) in rest)
        {
            document[name] = value?.DeepClone();
        }

        return document;
    }

    /// <summary>Always the same for the same seed, and nothing a picture would hold.</summary>
    public static byte[] Bytes(int length, int seed)
    {
        var bytes = new byte[length];
        new Random(seed).NextBytes(bytes);
        return bytes;
    }

    public static string ShortHash(byte[] jpeg) => Convert.ToHexStringLower(SHA256.HashData(jpeg))[..16];

    public static string Hash(string text) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)));
}

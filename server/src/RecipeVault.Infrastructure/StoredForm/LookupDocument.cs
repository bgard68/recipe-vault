using RecipeVault.Application.Sharing;

namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>
/// A lookup as stored. <see cref="UserId"/> is the partition, so here it holds the
/// lookup's and the user is in <see cref="OwnerId"/>. <see cref="Ttl"/> only while pending.
/// </summary>
internal sealed record LookupDocument(string Id, string UserId, string DocType, string OwnerId, string RecipeId, int? Ttl) : IStoredBlank
{
    public const string LookupDocType = "share-lookup";

    /// <summary>Names no user and no recipe, so a lookup without its field opens nothing.</summary>
    public static object Blank => new LookupDocument(Id: "", UserId: "", DocType: "", OwnerId: "", RecipeId: "", Ttl: null);

    public static LookupDocument From(ShareLookup lookup, int? ttl) =>
        new(ShareIds.LookupId, lookup.Partition, LookupDocType, lookup.UserId, lookup.RecipeId, ttl);
}

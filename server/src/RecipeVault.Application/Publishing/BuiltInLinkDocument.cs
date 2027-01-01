using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Publishing;

/// <summary>
/// Reads and changes one owner's links. A document of somebody else, left from before the setting named
/// this owner, counts as empty and is replaced whole. Every change drops the public snapshot, also one that
/// finds nothing to do: an earlier one that was given up may have landed after a visitor loaded it again.
/// </summary>
/// <param name="store">Where the links are kept.</param>
/// <param name="cache">Shows visitors what the links say.</param>
internal sealed class BuiltInLinkDocument(IBuiltInLinkStore store, PublicRecipeCache cache)
{
    /// <summary>Each lost attempt means another request changed the links, so a few are plenty.</summary>
    private const int MaxAttempts = 5;

    public static IReadOnlyDictionary<string, BuiltInLink> None { get; } = new Dictionary<string, BuiltInLink>(StringComparer.Ordinal);

    public async Task<IReadOnlyDictionary<string, BuiltInLink>> ReadAsync(string ownerId, CancellationToken cancellationToken) =>
        LinksOf(ownerId, await store.GetAsync(cancellationToken));

    /// <summary>
    /// Saves what <paramref name="change"/> makes of the links, in one write. Lost to another request, it is
    /// run again on what that one left, so neither loses anything. A result other than Ok is returned and
    /// nothing is saved.
    /// </summary>
    /// <exception cref="RecipeStoreException">The store failed, or other requests kept changing the links.</exception>
    public async Task<RecipeResult<IReadOnlyDictionary<string, BuiltInLink>>> ChangeAsync(
        string ownerId,
        Func<IReadOnlyDictionary<string, BuiltInLink>, Task<RecipeResult<IReadOnlyDictionary<string, BuiltInLink>>>> change,
        CancellationToken cancellationToken)
    {
        for (var attempt = 0; attempt < MaxAttempts; attempt++)
        {
            var stored = await store.GetAsync(cancellationToken);
            var current = LinksOf(ownerId, stored);
            var result = await change(current);
            if (result.Status != RecipeResultStatus.Ok)
            {
                return result;
            }

            if (Same(current, result.Value!))
            {
                cache.DropFor(ownerId);
                return result;
            }

            if (await cache.ChangeAsync(() => store.TrySaveAsync(new BuiltInLinks(ownerId, result.Value!), stored, cancellationToken)))
            {
                return result;
            }
        }

        throw KeptChanging();
    }

    /// <summary>The app's recipe that <paramref name="recipeId"/> stands for is not hidden any more.</summary>
    public Task ShowAsync(string ownerId, string recipeId, CancellationToken cancellationToken) =>
        ChangeAsync(
            ownerId,
            current => Task.FromResult(RecipeResult<IReadOnlyDictionary<string, BuiltInLink>>.Ok(current.ToDictionary(
                entry => entry.Key,
                entry => entry.Value.RecipeId == recipeId ? entry.Value with { Hidden = false } : entry.Value,
                StringComparer.Ordinal))),
            cancellationToken);

    /// <summary>The owner has no links any more. Somebody else's stay.</summary>
    public async Task RemoveAsync(string ownerId, CancellationToken cancellationToken)
    {
        for (var attempt = 0; attempt < MaxAttempts; attempt++)
        {
            if (await store.GetAsync(cancellationToken) is not { } stored || stored.Value.OwnerId != ownerId)
            {
                cache.DropFor(ownerId);
                return;
            }

            if (await cache.ChangeAsync(() => store.TryDeleteAsync(stored, cancellationToken)))
            {
                return;
            }
        }

        throw KeptChanging();
    }

    private static IReadOnlyDictionary<string, BuiltInLink> LinksOf(string ownerId, VersionedBuiltInLinks? stored) =>
        stored is not null && stored.Value.OwnerId == ownerId ? stored.Value.Links : None;

    /// <summary>A record compares its list by reference, so it cannot tell.</summary>
    private static bool Same(IReadOnlyDictionary<string, BuiltInLink> one, IReadOnlyDictionary<string, BuiltInLink> other) =>
        one.Count == other.Count
        && one.All(entry => other.TryGetValue(entry.Key, out var link)
            && entry.Value with { KeepBoth = link.KeepBoth } == link
            && entry.Value.KeepBoth.SequenceEqual(link.KeepBoth, StringComparer.Ordinal));

    /// <summary>Said to be unavailable, so that the caller tries again: it must not pass for done.</summary>
    private static RecipeStoreException KeptChanging() => new(
        RecipeStoreFailureKind.Unavailable,
        retryAfter: null,
        activityId: null,
        new InvalidOperationException("Other requests kept changing the links."));
}

/// <summary>What the links say about one of the owner's recipes.</summary>
internal static class BuiltInLinkLookup
{
    /// <summary>The id of the app's recipe that this one stands for; null when it is an ordinary recipe.</summary>
    public static string? BuiltInIdOf(this IReadOnlyDictionary<string, BuiltInLink> links, string recipeId) =>
        links.Where(entry => entry.Value.RecipeId == recipeId).Select(entry => entry.Key).Order(StringComparer.Ordinal).FirstOrDefault();

    /// <summary>
    /// Whether the recipe still has the app's own photo: it is the sample itself and has none of its own, or
    /// it has the very picture that was uploaded for the copy. Any other is the owner's.
    /// </summary>
    public static bool HasAppPhoto(this IReadOnlyDictionary<string, BuiltInLink> links, Recipe recipe) =>
        links.BuiltInIdOf(recipe.Id) is { } builtInId
        && (recipe.Photo is null ? recipe.Id == builtInId : recipe.Photo == links[builtInId].CopiedPhoto);
}

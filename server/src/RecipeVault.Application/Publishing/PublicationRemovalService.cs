using RecipeVault.Application.Recipes;

namespace RecipeVault.Application.Publishing;

/// <summary>
/// Takes things out of the public list. Always for the owner's id stored with the publication and never
/// for the configured one, so it also works while publishing is off, and someone else who deletes a
/// recipe with the same id (every account has the same sample ids) changes nothing. Doing it twice is
/// the same as doing it once.
/// </summary>
public sealed class PublicationRemovalService(
    IPublicationStore store, IRecipeRepository recipes, PublicRecipeCache cache, IBuiltInLinkStore links)
{
    /// <summary>Each lost attempt means another request changed the publication, so a few are plenty.</summary>
    private const int MaxAttempts = 5;

    private readonly BuiltInLinkDocument _links = new(links, cache);

    /// <summary>The recipe is not public any more, also when it was not before.</summary>
    public Task RemoveAsync(string ownerId, string recipeId, CancellationToken cancellationToken) =>
        ChangeAsync(ownerId, recipeId, stored => store.TryDeleteAsync(stored, cancellationToken), cancellationToken);

    /// <summary>The recipe is not in the demo any more. New accounts go on getting it if they did.</summary>
    public Task RemoveFromDemoAsync(string ownerId, string recipeId, CancellationToken cancellationToken) =>
        ChangeAsync(
            ownerId,
            recipeId,
            async stored => stored.Publication switch
            {
                { ForNewAccounts: false } => await store.TryDeleteAsync(stored, cancellationToken),
                { InDemo: false } => true,
                _ => await PublicationPlaces.TryChangeAsync(
                    store, stored, inDemo: false, forNewAccounts: true, cancellationToken) is not null,
            },
            cancellationToken);

    /// <summary>
    /// None of the user's recipes is public any more, and nothing is known of which of them stood for the
    /// app's or what was turned off. One at a time: a failure leaves the rest for the same call again. The
    /// links go last, because one of them may be all that keeps a recipe out of the demo.
    /// </summary>
    public async Task RemoveAllAsync(string ownerId, CancellationToken cancellationToken)
    {
        foreach (var publication in await ListAsync(ownerId, cancellationToken))
        {
            await RemoveAsync(ownerId, publication.RecipeId, cancellationToken);
        }

        await _links.RemoveAsync(ownerId, cancellationToken);
    }

    /// <summary>The recipe stays public, without its picture.</summary>
    public Task RemovePhotoAsync(string ownerId, string recipeId, CancellationToken cancellationToken) =>
        RemovePhotoAsync(ownerId, recipeId, onlyHash: null, cancellationToken);

    /// <summary>With <paramref name="onlyHash"/>, another picture than that one, published meanwhile, stays.</summary>
    public Task RemovePhotoAsync(string ownerId, string recipeId, string? onlyHash, CancellationToken cancellationToken) =>
        ChangeAsync(
            ownerId,
            recipeId,
            stored => stored.Publication is { Content: { Photo: { } photo } content } publication && (onlyHash is null || photo == onlyHash)
                ? store.TrySaveAsync(publication with { Content = content with { Photo = null } }, stored, photo: null, cancellationToken)
                : Task.FromResult(true),
            cancellationToken);

    /// <summary>
    /// <see cref="RemovePhotoAsync"/> for every public recipe of the user that has no picture of its own
    /// any more. One whose picture was replaced keeps the public one until the owner updates it.
    /// </summary>
    public async Task RemoveStalePhotosAsync(string ownerId, CancellationToken cancellationToken)
    {
        var withPhoto = (await ListAsync(ownerId, cancellationToken)).Where(p => p.Content.Photo is not null).Select(p => p.RecipeId).ToList();
        if (withPhoto.Count == 0)
        {
            return;
        }

        var current = await recipes.GetManyAsync(ownerId, withPhoto, cancellationToken);
        var havePhoto = current.Where(r => r.Recipe.Photo is not null).Select(r => r.Recipe.Id).ToHashSet(StringComparer.Ordinal);
        foreach (var recipeId in withPhoto.Where(id => !havePhoto.Contains(id)))
        {
            await RemovePhotoAsync(ownerId, recipeId, cancellationToken);
        }
    }

    /// <summary>What is not in this list is not changed by the caller, so the snapshot must not go on showing it.</summary>
    private async Task<List<Publication>> ListAsync(string ownerId, CancellationToken cancellationToken)
    {
        var stored = await store.ListAsync(cancellationToken);
        cache.DropFor(ownerId);
        return stored.Select(s => s.Publication).Where(p => p.OwnerId == ownerId).ToList();
    }

    /// <summary>Runs <paramref name="change"/> on what is stored, again when another request changed it first.</summary>
    private async Task ChangeAsync(
        string ownerId, string recipeId, Func<VersionedPublication, Task<bool>> change, CancellationToken cancellationToken)
    {
        for (var attempt = 0; attempt < MaxAttempts; attempt++)
        {
            if (await store.GetAsync(ownerId, recipeId, cancellationToken) is not { } stored)
            {
                cache.DropFor(ownerId);
                return;
            }

            if (await cache.ChangeAsync(() => change(stored)))
            {
                return;
            }
        }

        // Said to be unavailable, so that the caller tries again: it must not pass for done.
        throw new RecipeStoreException(
            RecipeStoreFailureKind.Unavailable,
            retryAfter: null,
            activityId: null,
            new InvalidOperationException("Other requests kept changing the publication."));
    }
}

namespace RecipeVault.Application.Publishing;

/// <summary>Changes only where a recipe is public: what it says, its picture and its first date stay.</summary>
internal static class PublicationPlaces
{
    /// <returns>The publication as it is now; null, with nothing written, when another request changed it first.</returns>
    public static async Task<Publication?> TryChangeAsync(
        IPublicationStore store, VersionedPublication stored, bool inDemo, bool forNewAccounts, CancellationToken cancellationToken)
    {
        var publication = stored.Publication;
        var photo = publication.Content.Photo is null
            ? null
            : await store.GetPhotoAsync(publication.OwnerId, publication.RecipeId, cancellationToken);

        // Another picture than the one named: it was replaced since, and then the store refuses this write
        // for its old version. Were it not, the named one would be lost, and no address may point to it.
        var named = photo?.Hash == publication.Content.Photo ? photo : null;
        var changed = publication with
        {
            InDemo = inDemo,
            ForNewAccounts = forNewAccounts,
            Content = publication.Content with { Photo = named?.Hash },
        };
        return await store.TrySaveAsync(changed, stored, named, cancellationToken) ? changed : null;
    }
}

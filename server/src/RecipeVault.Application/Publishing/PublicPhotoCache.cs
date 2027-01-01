using RecipeVault.Application.Freshness;
using RecipeVault.Domain.Photos;

namespace RecipeVault.Application.Publishing;

/// <summary>
/// The pictures that are public now. Each is read from the store on its first request and not with the
/// recipes: twenty of them are megabytes, and reading those again every ten minutes would use up the
/// store's free throughput. Kept while a public recipe names it, which is
/// <see cref="PublicationLimits.MaxPhotos"/> of at most 100 KB. One of a recipe that is turned off is not
/// given out, because the snapshot does not name it.
/// </summary>
public sealed class PublicPhotoCache(IPublicationStore store, PublicRecipeCache recipes)
{
    private readonly Lock _gate = new();
    private readonly Dictionary<string, Task<PublicPhoto?>> _photos = new(StringComparer.Ordinal);

    /// <summary>What <see cref="_photos"/> was last tidied for.</summary>
    private PublicRecipeSnapshot? _tidiedFor;

    /// <summary>The picture, or null when no public recipe has it now. Text that cannot be a hash costs no read.</summary>
    public async Task<PublicPhoto?> FindAsync(string hash, CancellationToken cancellationToken)
    {
        if (hash.Length != JpegPhoto.HashLength || !hash.All(char.IsAsciiHexDigitLower))
        {
            return null;
        }

        var snapshot = await recipes.GetAsync(cancellationToken);
        if (snapshot.Publications.FirstOrDefault(p => p.Content.Photo == hash) is not { } publication)
        {
            return null;
        }

        Task<PublicPhoto?>? load;
        lock (_gate)
        {
            Tidy(snapshot);
            if (!_photos.TryGetValue(hash, out load))
            {
                // On another thread, so that nothing of it runs while the lock is held.
                load = Detached.Run(() => LoadAsync(publication, hash));
                _photos[hash] = load;
            }
        }

        return await load.WaitAsync(cancellationToken);
    }

    /// <summary>Forgets the pictures that are not public any more.</summary>
    private void Tidy(PublicRecipeSnapshot snapshot)
    {
        if (ReferenceEquals(snapshot, _tidiedFor))
        {
            return;
        }

        _tidiedFor = snapshot;
        var named = snapshot.Publications.Select(p => p.Content.Photo).ToHashSet(StringComparer.Ordinal);
        foreach (var hash in _photos.Keys.Where(hash => !named.Contains(hash)).ToList())
        {
            _photos.Remove(hash);
        }
    }

    /// <summary>Only a picture that was found is kept: a failure, or one replaced meanwhile, is asked for again.</summary>
    private async Task<PublicPhoto?> LoadAsync(Publication publication, string hash)
    {
        PublicPhoto? found = null;
        try
        {
            var photo = await store.GetPhotoAsync(publication.OwnerId, publication.RecipeId, CancellationToken.None);
            found = photo?.Hash == hash ? photo : null;
            return found;
        }
        finally
        {
            if (found is null)
            {
                lock (_gate)
                {
                    _photos.Remove(hash);
                }
            }
        }
    }
}

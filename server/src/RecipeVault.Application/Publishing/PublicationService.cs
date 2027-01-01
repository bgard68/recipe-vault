using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Publishing;

/// <summary>
/// What the owner chose. <paramref name="Notes"/> and <paramref name="Photo"/> are what they were shown,
/// or null to leave it out. They are only compared with what is stored: that is what becomes public.
/// </summary>
public sealed record PublicationChoices(bool InDemo, bool ForNewAccounts, string? Notes, string? Photo)
{
    /// <summary>
    /// With the app's own photo of the recipe that this one stands for. Not together with
    /// <see cref="Photo"/>, and only while the recipe still has that photo.
    /// </summary>
    public bool AppPhoto { get; init; }

    /// <summary>Blank notes are none, so notes written later do not count as published before.</summary>
    public bool IncludesNotes => !string.IsNullOrWhiteSpace(Notes);
}

/// <summary>
/// A publication beside the recipe as it is now. <paramref name="Changed"/>: publishing it again with the
/// same choices would show something else. The other two say that this would make new notes or a new
/// picture public, which the owner has to see first.
/// </summary>
public sealed record PublicationState(Publication Publication, bool Changed, bool NotesChanged, bool PhotoChanged);

/// <summary>
/// Makes recipes public. Who may do so is decided before this is called; every call takes that user's id
/// and reads only that user's recipes. It reads the store and not the public snapshot, so the owner sees
/// the present state, also while the snapshot cannot be loaded.
/// </summary>
public sealed class PublicationService(
    IPublicationStore store,
    IRecipeRepository recipes,
    RecipePhotoService photos,
    PublicationRemovalService removal,
    PublicationLeftovers leftovers,
    PublicRecipeCache cache,
    TimeProvider clock,
    IBuiltInLinkStore links)
{
    /// <inheritdoc cref="PublicationLimits.MaxPublications"/>
    public const int MaxPublications = PublicationLimits.MaxPublications;

    public const string NoPlaceMessage = "Choose the demo, new accounts or both.";
    public const string NotesChangedMessage = "The notes were changed or removed since you opened this. Look at them again, then try once more.";
    public const string PhotoChangedMessage = "The photo was changed or removed since you opened this. Look at it again, then try once more.";
    public const string ConflictMessage = "This recipe was published at the same time by another request. Reload and try again.";
    public const string TwoPhotosMessage = "Choose the app's photo or your own, not both.";
    public const string NoAppPhotoMessage = "This recipe does not stand for one of the app's, so there is no photo of the app for it.";
    public const string TooLargeMessage = PublicationLimits.TooLargeMessage;
    public const string NewAccountsFullMessage = PublicationLimits.NewAccountsFullMessage;
    public static readonly string FullMessage = PublicationLimits.FullMessage;

    private readonly BuiltInLinkDocument _links = new(links, cache);

    /// <summary>
    /// The user's public recipes, oldest first. Visitors get what the owner sees here: a removal that was
    /// given up may have landed since, and an owner who finds the recipe gone does not ask for it again.
    /// </summary>
    public async Task<IReadOnlyList<PublicationState>> ListAsync(string userId, CancellationToken cancellationToken)
    {
        var stored = await store.ListAsync(cancellationToken);
        cache.DropFor(userId);
        var published = stored
            .Select(s => s.Publication)
            .Where(p => p.OwnerId == userId)
            .OrderBy(p => p.PublishedAt, StringComparer.Ordinal)
            .ThenBy(p => p.PublicId, StringComparer.Ordinal)
            .ToList();
        var linked = await _links.ReadAsync(userId, cancellationToken);
        return (await leftovers.TakeBackAsync(userId, published, cancellationToken))
            .Select(p => StateOf(p.Publication, p.Recipe, linked))
            .ToList();
    }

    /// <summary>
    /// Makes the recipe public as it is now, or updates what is public. An update keeps the public id
    /// and the first date, so copies follow it and the list keeps its order. Put in the demo, one that the
    /// owner had turned off is on again, and only once this version of it is there. The app's recipe does
    /// not show in between, and if the last step fails the same request again finishes it.
    /// </summary>
    public async Task<RecipeResult<PublicationState>> PublishAsync(
        string userId, string recipeId, PublicationChoices choices, CancellationToken cancellationToken)
    {
        if (!choices.InDemo && !choices.ForNewAccounts)
        {
            return RecipeResult<PublicationState>.Invalid(NoPlaceMessage);
        }

        if (choices is { AppPhoto: true, Photo: not null })
        {
            return RecipeResult<PublicationState>.Invalid(TwoPhotosMessage);
        }

        for (var attempt = 0; attempt < RecipeService.MaxUpdateAttempts; attempt++)
        {
            if (await recipes.GetForUpdateAsync(userId, recipeId, cancellationToken) is not { } found)
            {
                // Left behind if an earlier request like this one failed after its recipe was deleted.
                await removal.RemoveAsync(userId, recipeId, cancellationToken);
                return RecipeResult<PublicationState>.NotFound();
            }

            if (choices.Notes is { } shownNotes && !string.Equals(found.Recipe.Notes, shownNotes, StringComparison.Ordinal))
            {
                return RecipeResult<PublicationState>.Conflict(NotesChangedMessage);
            }

            PublicPhoto? photo = null;
            if (choices.Photo is { } shown)
            {
                if (found.Recipe.Photo != shown
                    || await photos.FindAsync(userId, recipeId, cancellationToken) is not { } own
                    || own.Hash != shown)
                {
                    return RecipeResult<PublicationState>.Conflict(PhotoChangedMessage);
                }

                photo = new PublicPhoto(own.Hash, own.Jpeg);
            }

            if (choices.AppPhoto)
            {
                var linked = await _links.ReadAsync(userId, cancellationToken);
                if (linked.BuiltInIdOf(recipeId) is null)
                {
                    return RecipeResult<PublicationState>.Invalid(NoAppPhotoMessage);
                }

                if (!linked.HasAppPhoto(found.Recipe))
                {
                    return RecipeResult<PublicationState>.Conflict(PhotoChangedMessage);
                }
            }

            var (existing, others) = await PublishedAsync(userId, recipeId, cancellationToken);
            var publication = new Publication(
                userId,
                recipeId,
                existing?.Publication.PublicId ?? PublicRecipe.NewId(),
                choices.InDemo,
                choices.ForNewAccounts,
                choices.IncludesNotes,
                existing?.Publication.PublishedAt ?? IsoTimestamp.Format(clock.GetUtcNow()),
                PublicRecipeContent.From(found.Recipe, choices.IncludesNotes, includePhoto: photo is not null))
            {
                AppPhoto = choices.AppPhoto,
            };
            if (PublicationLimits.RefusalFor(publication, existing?.Publication, others) is { } refusal)
            {
                return RecipeResult<PublicationState>.LimitReached(refusal);
            }

            if (await cache.ChangeAsync(() => store.TrySaveAsync(publication, existing, photo, cancellationToken)))
            {
                return await AfterSaveAsync(publication);
            }
        }

        return RecipeResult<PublicationState>.Conflict(ConflictMessage);
    }

    /// <summary>
    /// Changes only where the recipe is public. What is public of it stays as it is, and a recipe that is
    /// turned off stays off: this says nothing about that. NotFound when it is not public.
    /// </summary>
    public async Task<RecipeResult<PublicationState>> ChangePlacesAsync(
        string userId, string recipeId, bool inDemo, bool forNewAccounts, CancellationToken cancellationToken)
    {
        if (!inDemo && !forNewAccounts)
        {
            return RecipeResult<PublicationState>.Invalid(NoPlaceMessage);
        }

        for (var attempt = 0; attempt < RecipeService.MaxUpdateAttempts; attempt++)
        {
            if (await recipes.GetForUpdateAsync(userId, recipeId, cancellationToken) is not { } found)
            {
                // Left behind, as in PublishAsync.
                await removal.RemoveAsync(userId, recipeId, cancellationToken);
                return RecipeResult<PublicationState>.NotFound();
            }

            var (existing, others) = await PublishedAsync(userId, recipeId, cancellationToken);
            if (existing is null)
            {
                return RecipeResult<PublicationState>.NotFound();
            }

            var wanted = existing.Publication with { InDemo = inDemo, ForNewAccounts = forNewAccounts };
            if (PublicationLimits.RefusalFor(wanted, existing.Publication, others) is { } refusal)
            {
                return RecipeResult<PublicationState>.LimitReached(refusal);
            }

            var linked = await _links.ReadAsync(userId, cancellationToken);

            // Nothing to look at afterwards, as after a publish: a delete meanwhile makes this write fail.
            if (await cache.ChangeAsync(() => PublicationPlaces.TryChangeAsync(
                    store, existing, inDemo, forNewAccounts, cancellationToken)) is { } changed)
            {
                return RecipeResult<PublicationState>.Ok(StateOf(changed, found.Recipe, linked));
            }
        }

        return RecipeResult<PublicationState>.Conflict(ConflictMessage);
    }

    /// <summary>What is public of this recipe, and the user's other publications.</summary>
    private async Task<(VersionedPublication? Existing, IReadOnlyList<Publication> Others)> PublishedAsync(
        string userId, string recipeId, CancellationToken cancellationToken)
    {
        var published = (await store.ListAsync(cancellationToken)).Where(s => s.Publication.OwnerId == userId).ToList();
        return (
            published.Find(s => s.Publication.RecipeId == recipeId),
            published.Select(s => s.Publication).Where(p => p.RecipeId != recipeId).ToList());
    }

    /// <summary>
    /// The recipe may have been deleted, or its picture removed or exchanged, while this ran, and that
    /// request found nothing public to remove yet. Not cancelled with the request: the publication is already there.
    /// </summary>
    private async Task<RecipeResult<PublicationState>> AfterSaveAsync(Publication publication)
    {
        var (userId, recipeId) = (publication.OwnerId, publication.RecipeId);
        if (await recipes.GetForUpdateAsync(userId, recipeId, CancellationToken.None) is not { } now)
        {
            await removal.RemoveAsync(userId, recipeId, CancellationToken.None);
            return RecipeResult<PublicationState>.NotFound();
        }

        if (publication.Content.Photo is { } hash && now.Recipe.Photo != hash)
        {
            await removal.RemovePhotoAsync(userId, recipeId, onlyHash: hash, CancellationToken.None);
            publication = publication with { Content = publication.Content with { Photo = null } };
        }

        // Never a 429, which would say that nothing was done: the publication is saved.
        IReadOnlyDictionary<string, BuiltInLink> linked = BuiltInLinkDocument.None;
        await CleanUpAfterDelete.RunAsync(deleted: true, async () =>
        {
            if (publication.InDemo)
            {
                await _links.ShowAsync(userId, recipeId, CancellationToken.None);
            }

            if (publication.AppPhoto)
            {
                linked = await _links.ReadAsync(userId, CancellationToken.None);
            }
        });
        return RecipeResult<PublicationState>.Ok(StateOf(publication, now.Recipe, linked));
    }

    /// <param name="publication">What is public.</param>
    /// <param name="recipe">The recipe now; null when it is gone, or could not be looked for, and the publication is still there.</param>
    /// <param name="linked">The owner's links; needed only for the app's photo.</param>
    private static PublicationState StateOf(Publication publication, Recipe? recipe, IReadOnlyDictionary<string, BuiltInLink> linked)
    {
        if (recipe is null)
        {
            return new PublicationState(publication, Changed: true, NotesChanged: false, PhotoChanged: false);
        }

        var published = publication.Content;
        var hasPhoto = published.Photo is not null;
        var appPhotoGone = publication.AppPhoto && !linked.HasAppPhoto(recipe);
        return new PublicationState(
            publication,
            Changed: appPhotoGone || !PublicRecipeContent.From(recipe, publication.IncludesNotes, hasPhoto).Says(published),
            NotesChanged: publication.IncludesNotes && recipe.Notes != published.Notes,
            PhotoChanged: appPhotoGone || (hasPhoto && recipe.Photo != published.Photo));
    }
}

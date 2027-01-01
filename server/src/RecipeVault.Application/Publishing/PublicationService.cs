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
    TimeProvider clock)
{
    /// <summary>Most recipes that can be public. A soft limit: requests at the same moment can each see room for one more.</summary>
    public const int MaxPublications = 20;

    /// <summary>Largest public recipe without its picture, as stored JSON. An ordinary one is about 2 KB.</summary>
    public const int MaxContentBytes = 40_000;

    /// <summary>All recipes for new accounts together: they are written in one batch, on somebody's very first request.</summary>
    public const int MaxNewAccountBytes = 200_000;

    public const string NoPlaceMessage = "Choose the demo, new accounts or both.";
    public const string NotesChangedMessage = "The notes were changed or removed since you opened this. Look at them again, then try once more.";
    public const string PhotoChangedMessage = "The photo was changed or removed since you opened this. Look at it again, then try once more.";
    public const string ConflictMessage = "This recipe was published at the same time by another request. Reload and try again.";
    public const string TooLargeMessage = "This recipe is too long to make public. Shorten it and try again.";

    public const string NewAccountsFullMessage =
        "The recipes for new accounts are too long together. Shorten one, or take one out, and try again.";

    public static readonly string FullMessage =
        $"You can make up to {MaxPublications} recipes public. Remove one to add another.";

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
        return (await leftovers.TakeBackAsync(userId, published, cancellationToken)).Select(p => StateOf(p.Publication, p.Recipe)).ToList();
    }

    /// <summary>
    /// Makes the recipe public as it is now, or updates what is public. An update keeps the public id
    /// and the first date, so copies follow it and the list keeps its order.
    /// </summary>
    public async Task<RecipeResult<PublicationState>> PublishAsync(
        string userId, string recipeId, PublicationChoices choices, CancellationToken cancellationToken)
    {
        if (!choices.InDemo && !choices.ForNewAccounts)
        {
            return RecipeResult<PublicationState>.Invalid(NoPlaceMessage);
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

            var content = PublicRecipeContent.From(found.Recipe, choices.IncludesNotes, includePhoto: photo is not null);
            var published = (await store.ListAsync(cancellationToken)).Where(s => s.Publication.OwnerId == userId).ToList();
            var existing = published.Find(s => s.Publication.RecipeId == recipeId);
            if (RefusalFor(content, choices, published.Where(s => s != existing).Select(s => s.Publication).ToList()) is { } refusal)
            {
                return RecipeResult<PublicationState>.LimitReached(refusal);
            }

            var publication = new Publication(
                userId,
                recipeId,
                existing?.Publication.PublicId ?? PublicRecipe.NewId(),
                choices.InDemo,
                choices.ForNewAccounts,
                choices.IncludesNotes,
                existing?.Publication.PublishedAt ?? IsoTimestamp.Format(clock.GetUtcNow()),
                content);
            if (await cache.ChangeAsync(() => store.TrySaveAsync(publication, existing, photo, cancellationToken)))
            {
                return await AfterSaveAsync(publication);
            }
        }

        return RecipeResult<PublicationState>.Conflict(ConflictMessage);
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

        return RecipeResult<PublicationState>.Ok(StateOf(publication, now.Recipe));
    }

    private static string? RefusalFor(PublicRecipeContent content, PublicationChoices choices, IReadOnlyList<Publication> others)
    {
        var size = content.SizeInBytes();
        return others.Count >= MaxPublications ? FullMessage
            : size > MaxContentBytes ? TooLargeMessage
            : choices.ForNewAccounts && size + others.Where(p => p.ForNewAccounts).Sum(p => p.Content.SizeInBytes()) > MaxNewAccountBytes
                ? NewAccountsFullMessage
            : null;
    }

    /// <param name="publication">What is public.</param>
    /// <param name="recipe">The recipe now; null when it is gone, or could not be looked for, and the publication is still there.</param>
    private static PublicationState StateOf(Publication publication, Recipe? recipe)
    {
        if (recipe is null)
        {
            return new PublicationState(publication, Changed: true, NotesChanged: false, PhotoChanged: false);
        }

        var published = publication.Content;
        var hasPhoto = published.Photo is not null;
        return new PublicationState(
            publication,
            Changed: !PublicRecipeContent.From(recipe, publication.IncludesNotes, hasPhoto).Says(published),
            NotesChanged: publication.IncludesNotes && recipe.Notes != published.Notes,
            PhotoChanged: hasPhoto && recipe.Photo != published.Photo);
    }
}

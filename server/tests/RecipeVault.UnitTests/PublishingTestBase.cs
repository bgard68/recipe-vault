using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The publishing services over the in-memory stores, with <c>user-1</c> as the owner, who has the
/// recipe <c>r-1</c>. <see cref="_configured"/> is the setting and can change at any time.
/// </summary>
public abstract class PublishingTestBase : SharingTestBase
{
    private protected string? _configured = Me;
    private protected readonly InMemoryPublicationStore _store = new();
    private protected readonly PublishingOwner _owner;
    private protected readonly PublicRecipeCache _cache;
    private protected readonly PublicPhotoCache _publicPhotos;
    private protected readonly RecipePhotoService _photos;
    private protected readonly PublicationRemovalService _unpublishing;
    private protected readonly PublicationService _publishing;
    private protected readonly PublishedRecipeRemovalService _removal;
    private protected readonly PublicSamples _publicSamples;

    protected PublishingTestBase()
    {
        _owner = new PublishingOwner(() => _configured);
        _cache = new PublicRecipeCache(_store, _owner, _clock);
        _publicPhotos = new PublicPhotoCache(_store, _cache);
        _photos = new RecipePhotoService(_recipes, new InMemoryRecipePhotoStore(_recipes), _clock);
        _unpublishing = new PublicationRemovalService(_store, _recipes, _cache);
        _publishing = new PublicationService(_store, _recipes, _photos, _unpublishing, new PublicationLeftovers(_recipes, _unpublishing), _cache, _clock);
        _removal = new PublishedRecipeRemovalService(
            new RecipeRemovalService(_deletion, _restore, _userData, _photos), _photos, _unpublishing);
        _publicSamples = new PublicSamples(_cache, _owner);
    }

    private protected static PublicationChoices Choices(
        bool inDemo = true, bool forNewAccounts = false, string? notes = null, string? photo = null) =>
        new(inDemo, forNewAccounts, notes, photo);

    private protected async Task<PublicationState> PublishAsync(string id = Id, PublicationChoices? choices = null, string userId = Me)
    {
        var result = await _publishing.PublishAsync(userId, id, choices ?? Choices(), None);
        Assert.Equal((RecipeResultStatus.Ok, null), (result.Status, result.Error));
        return result.Value!;
    }

    private protected async Task<string> SavePhotoAsync(int number, string id = Id)
    {
        Assert.Equal(RecipeResultStatus.Ok, (await _photos.SaveAsync(Me, id, TestJpeg.Photo(number), None)).Status);
        return TestJpeg.Photo(number).Hash;
    }

    private protected Recipe Stored(string id = Id, string userId = Me) => _recipes.All.Single(r => r.UserId == userId && r.Id == id);

    private protected async Task<IReadOnlyList<string>> PublicTitlesAsync() =>
        (await _cache.GetAsync(None)).Publications.Select(p => p.Content.Title).ToList();
}

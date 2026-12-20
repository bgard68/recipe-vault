using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// A recipe with the store's version of it (a Cosmos ETag, or a hash of the stored JSON). The
/// version changes whenever the stored recipe changes. Every store gives it as a strong HTTP
/// entity tag, quoted (<c>"..."</c>), so the API can send it as the <c>ETag</c> header unchanged
/// and compare an <c>If-Match</c> with it as an ordinal string.
/// </summary>
public sealed record VersionedRecipe(Recipe Recipe, string Version);

public enum ReplaceStatus
{
    Replaced,

    /// <summary>The stored recipe is no longer the version that was read: someone else changed it.</summary>
    Conflict,

    /// <summary>The recipe is gone: deleted since it was read.</summary>
    NotFound,
}

/// <summary>
/// The outcome of an optimistic-concurrency replace (<see cref="IRecipeRepository.ReplaceAsync"/>).
/// <see cref="Version"/> is the new version when <see cref="Status"/> is <see cref="ReplaceStatus.Replaced"/>.
/// </summary>
public sealed record ReplaceOutcome(ReplaceStatus Status, Recipe? Recipe, string? Version = null)
{
    public static ReplaceOutcome Conflict { get; } = new(ReplaceStatus.Conflict, null);

    public static ReplaceOutcome NotFound { get; } = new(ReplaceStatus.NotFound, null);

    public static ReplaceOutcome Replaced(Recipe recipe, string version) => new(ReplaceStatus.Replaced, recipe, version);
}

/// <summary>The outcome of a conditional delete (<see cref="IRecipeRepository.DeleteIfMatchAsync"/>).</summary>
public enum DeleteStatus
{
    Deleted,

    /// <summary>The stored recipe is not at the expected version; nothing was deleted.</summary>
    Conflict,

    /// <summary>The user has no recipe with that id.</summary>
    NotFound,
}

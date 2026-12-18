using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.Recipes;

/// <summary>
/// A recipe as read for an update, with the store's opaque version of it (a Cosmos ETag, or a
/// hash of the stored JSON). The version changes whenever the stored recipe changes.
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

/// <summary>The outcome of an optimistic-concurrency replace (<see cref="IRecipeRepository.ReplaceAsync"/>).</summary>
public sealed record ReplaceOutcome(ReplaceStatus Status, Recipe? Recipe)
{
    public static ReplaceOutcome Conflict { get; } = new(ReplaceStatus.Conflict, null);

    public static ReplaceOutcome NotFound { get; } = new(ReplaceStatus.NotFound, null);

    public static ReplaceOutcome Replaced(Recipe recipe) => new(ReplaceStatus.Replaced, recipe);
}

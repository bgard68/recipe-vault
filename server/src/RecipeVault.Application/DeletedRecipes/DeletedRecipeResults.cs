using RecipeVault.Domain.Recipes;

namespace RecipeVault.Application.DeletedRecipes;

/// <summary>What one delete did. <paramref name="DeletedId"/> names the kept recipe; null when it was deleted for good.</summary>
public sealed record RecipeDeleted(string? DeletedId);

/// <summary>A kept recipe as the user sees it. <paramref name="DaysLeft"/> is rounded up, from 1 to <see cref="DeletedRecipeService.KeptDays"/>.</summary>
public sealed record KeptRecipe(DeletedRecipe Recipe, int DaysLeft);

/// <summary>The user's kept recipes, newest first. <paramref name="Full"/>: the next deletes push out the oldest.</summary>
public sealed record KeptRecipes(IReadOnlyList<KeptRecipe> Recipes, bool Full);

public enum RestoreResultStatus
{
    Ok,

    /// <summary>No such deleted recipe, or its time is over, or it was restored and deleted again since.</summary>
    NotFound,

    /// <summary>There is no room for it. Nothing was restored, and it stays kept.</summary>
    LimitReached,
}

/// <summary>Which room there is none of.</summary>
public enum RestoreLimit
{
    Recipes,
    Storage,
    Photos,
}

/// <summary>
/// The outcome of a restore: the recipe with its version and whether it has another id than before, or the
/// limit with a message fit to show.
/// </summary>
public sealed record RestoreResult
{
    private RestoreResult(RestoreResultStatus status) => Status = status;

    public RestoreResultStatus Status { get; }

    public Recipe? Recipe { get; private init; }

    public string? Version { get; private init; }

    public bool NewId { get; private init; }

    public RestoreLimit? Limit { get; private init; }

    public string? Error { get; private init; }

    internal static RestoreResult NotFound { get; } = new(RestoreResultStatus.NotFound);

    internal static RestoreResult Ok(Recipe recipe, string version, bool newId) =>
        new(RestoreResultStatus.Ok) { Recipe = recipe, Version = version, NewId = newId };

    internal static RestoreResult LimitReached(RestoreLimit limit, string error) =>
        new(RestoreResultStatus.LimitReached) { Limit = limit, Error = error };
}

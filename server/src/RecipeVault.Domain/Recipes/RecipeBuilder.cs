using System.Diagnostics.CodeAnalysis;

namespace RecipeVault.Domain.Recipes;

/// <summary>
/// Turns caller input into a valid <see cref="Recipe"/>: a new one, or the existing recipe given to
/// <see cref="Build"/> with the sent fields applied. Lenient where the original API was lenient (unknown category or
/// difficulty falls back, numbers are clamped, tags are cleaned) and strict where it was strict
/// (new links must be https, the title must not end up empty).
/// </summary>
public static class RecipeBuilder
{
    public static RecipeBuildResult Build(
        RecipeInput input,
        string userId,
        Recipe? existing,
        Func<string> newId,
        DateTimeOffset now)
    {
        // Links are checked before the title so an update reports a bad link first, as the
        // original API did.
        if (!RecipeLink.TryNormalize(input.ImageUrl, "imageUrl", existing?.ImageUrl, out var imageUrl, out var error) ||
            !RecipeLink.TryNormalize(input.SourceUrl, "sourceUrl", existing?.SourceUrl, out var sourceUrl, out error))
        {
            return RecipeBuildResult.Invalid(error);
        }

        var title = (input.Title ?? existing?.Title ?? string.Empty).Trim();
        if (title.Length == 0)
        {
            return RecipeBuildResult.Invalid(RecipeRules.TitleRequiredMessage);
        }

        var timestamp = IsoTimestamp.Format(now);
        var recipe = new Recipe(
            Id: existing?.Id ?? newId(),
            UserId: userId,
            Title: title,
            Description: input.Description?.Trim() ?? existing?.Description ?? string.Empty,
            Category: Pick(input.Category, RecipeRules.Categories, existing?.Category, RecipeRules.DefaultCategory),
            Difficulty: Pick(input.Difficulty, RecipeRules.Difficulties, existing?.Difficulty, RecipeRules.DefaultDifficulty),
            PrepTime: RecipeRules.PrepTime.Normalize(input.PrepTime, existing?.PrepTime),
            CookTime: RecipeRules.CookTime.Normalize(input.CookTime, existing?.CookTime),
            Servings: RecipeRules.Servings.Normalize(input.Servings, existing?.Servings),
            Rating: RecipeRules.Rating.Normalize(input.Rating, existing?.Rating),
            Favorite: input.Favorite ?? existing?.Favorite ?? false,
            Tags: input.Tags is null ? existing?.Tags ?? [] : NormalizeTags(input.Tags),
            Ingredients: input.Ingredients is null ? existing?.Ingredients ?? [] : NormalizeIngredients(input.Ingredients, newId),
            Steps: input.Steps is null ? existing?.Steps ?? [] : NormalizeSteps(input.Steps),
            Notes: input.Notes?.Trim() ?? existing?.Notes ?? string.Empty,
            ImageUrl: imageUrl,
            SourceUrl: sourceUrl,
            CreatedAt: existing?.CreatedAt ?? timestamp,
            UpdatedAt: timestamp,
            Photo: existing?.Photo);

        return RecipeTextLimits.FirstViolation(input, recipe) is { } tooLong
            ? RecipeBuildResult.Invalid(tooLong)
            : RecipeBuildResult.Valid(recipe);
    }

    private static string Pick(string? sent, IReadOnlySet<string> allowed, string? existing, string fallback) =>
        sent is not null && allowed.Contains(sent) ? sent : existing ?? fallback;

    /// <summary>Trimmed, lower-cased, blanks dropped, first occurrence kept, at most 12.</summary>
    private static List<string> NormalizeTags(IEnumerable<string> tags) =>
        tags.Select(t => t.Trim().ToLowerInvariant())
            .Where(t => t.Length > 0)
            .Distinct(StringComparer.Ordinal)
            .Take(RecipeRules.MaxTags)
            .ToList();

    private static List<string> NormalizeSteps(IEnumerable<string> steps) =>
        steps.Select(s => s.Trim()).Where(s => s.Length > 0).ToList();

    private static List<Ingredient> NormalizeIngredients(IEnumerable<IngredientInput> ingredients, Func<string> newId) =>
        ingredients
            .Select(i => (Input: i, Item: i.Item?.Trim() ?? string.Empty))
            .Where(x => x.Item.Length > 0)
            .Select(x => new Ingredient(
                Id: x.Input.Id?.Trim() is { Length: > 0 } id ? id : newId(),
                Amount: x.Input.Amount?.Trim() ?? string.Empty,
                Unit: x.Input.Unit?.Trim() ?? string.Empty,
                Item: x.Item))
            .ToList();
}

/// <summary>Either a valid recipe or the message explaining why the input was refused.</summary>
public sealed record RecipeBuildResult
{
    private RecipeBuildResult(Recipe? recipe, string? error)
    {
        Recipe = recipe;
        Error = error;
    }

    public Recipe? Recipe { get; }

    public string? Error { get; }

    [MemberNotNullWhen(true, nameof(Recipe))]
    [MemberNotNullWhen(false, nameof(Error))]
    public bool IsValid => Recipe is not null;

    public static RecipeBuildResult Valid(Recipe recipe) => new(recipe, null);

    public static RecipeBuildResult Invalid(string error) => new(null, error);
}

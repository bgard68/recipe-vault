namespace RecipeVault.Domain.Kitchen;

/// <summary>
/// Turns the items a caller sent into a valid <see cref="ShoppingList"/>, or says what is wrong
/// with the first bad one. Strict for the same reason as <see cref="MealPlanBuilder"/>.
/// </summary>
public static class ShoppingListBuilder
{
    public static readonly string TooManyMessage = $"A shopping list can have at most {KitchenRules.MaxShoppingItems} items.";

    public static KitchenBuildResult<ShoppingList> Build(IReadOnlyList<ShoppingItemInput> inputs)
    {
        ArgumentNullException.ThrowIfNull(inputs);
        if (inputs.Count > KitchenRules.MaxShoppingItems)
        {
            return KitchenBuildResult<ShoppingList>.Invalid(TooManyMessage);
        }

        var ids = new HashSet<string>(StringComparer.Ordinal);
        var items = new List<ShoppingItem>(inputs.Count);
        foreach (var input in inputs)
        {
            if (Problem(input, $"Item {items.Count + 1}", ids) is { } problem)
            {
                return KitchenBuildResult<ShoppingList>.Invalid(problem);
            }

            // Problem found every field present and valid.
            items.Add(new ShoppingItem(
                input.Id!,
                input.Amount!.Trim(),
                input.Unit!.Trim(),
                input.Item!.Trim(),
                input.Checked!.Value,
                input.Sources!.Select(s => s!.Trim()).ToList()));
        }

        return KitchenBuildResult<ShoppingList>.Valid(new ShoppingList(items));
    }

    private static string? Problem(ShoppingItemInput input, string name, HashSet<string> ids) =>
        KitchenChecks.UniqueId(input.Id, $"{name} id", ids)
        ?? KitchenChecks.Text(input.Amount, $"{name} amount", KitchenRules.MaxItemFieldLength)
        ?? KitchenChecks.Text(input.Unit, $"{name} unit", KitchenRules.MaxItemFieldLength)
        ?? KitchenChecks.Text(input.Item, $"{name} item", KitchenRules.MaxItemFieldLength)
        ?? (string.IsNullOrWhiteSpace(input.Item) ? $"{name} item must not be blank." : null)
        ?? (input.Checked is null ? $"{name} checked must be true or false." : null)
        ?? SourcesProblem(input.Sources, name);

    private static string? SourcesProblem(IReadOnlyList<string?>? sources, string name)
    {
        if (sources is null)
        {
            return $"{name} sources must be a list.";
        }

        return sources.Count > KitchenRules.MaxSources
            ? $"{name} can have at most {KitchenRules.MaxSources} sources."
            : sources
                .Select((source, index) => KitchenChecks.Text(source, $"{name} source {index + 1}", KitchenRules.MaxTitleLength))
                .FirstOrDefault(problem => problem is not null);
    }
}

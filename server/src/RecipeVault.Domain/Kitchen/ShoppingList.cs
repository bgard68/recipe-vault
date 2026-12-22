namespace RecipeVault.Domain.Kitchen;

/// <summary>
/// A user's shopping list: the whole document, as stored and as the web app reads it
/// (src/types/kitchen.ts).
/// </summary>
public sealed record ShoppingList(IReadOnlyList<ShoppingItem> Items)
{
    public static ShoppingList Empty { get; } = new([]);
}

/// <summary>
/// One thing to buy. <see cref="Sources"/> holds the titles of the recipes it is for, and is empty
/// for an item typed by hand.
/// </summary>
public sealed record ShoppingItem(string Id, string Amount, string Unit, string Item, bool Checked, IReadOnlyList<string> Sources);

/// <summary>An item as sent: null for a field (or a source) that is missing or of the wrong type.</summary>
public sealed record ShoppingItemInput(
    string? Id,
    string? Amount,
    string? Unit,
    string? Item,
    bool? Checked,
    IReadOnlyList<string?>? Sources);

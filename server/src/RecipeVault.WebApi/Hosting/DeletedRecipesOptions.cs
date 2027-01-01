namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// The <c>DeletedRecipes</c> configuration section. While it is off no deleted recipe is kept: a delete
/// that asks to be undoable is refused, and any other deletes for good, as before there was a choice.
/// What is kept already can be restored and erased either way.
/// </summary>
public sealed class DeletedRecipesOptions
{
    public const string SectionName = "DeletedRecipes";

    /// <summary>
    /// Anything but <c>true</c> is off. Text rather than a bool, as <see cref="SharingOptions.Enabled"/>
    /// is: a bool set to "off" would stop the whole API at its next start.
    /// </summary>
    public string Enabled { get; set; } = bool.TrueString;

    public bool IsOn => bool.TryParse(Enabled, out var enabled) && enabled;

    /// <summary>Whether <see cref="Enabled"/> is a mistake rather than a choice, to log at start.</summary>
    public bool IsInvalid => !bool.TryParse(Enabled, out _);
}

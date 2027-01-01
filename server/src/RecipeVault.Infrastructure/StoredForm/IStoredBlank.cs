namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>
/// A stored type that brings its own blank: a document the stores keep beside the recipes, or one that
/// belongs to one store, which <see cref="StoredDefaults"/> must not know, because the stores depend on it.
/// </summary>
internal interface IStoredBlank
{
    /// <summary>An instance of the type itself, with the default of each field, as in <see cref="StoredDefaults"/>.</summary>
    static abstract object Blank { get; }
}

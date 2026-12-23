namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>
/// A stored type that belongs to one store and brings its own blank, so that
/// <see cref="StoredDefaults"/> need not know the stores, which depend on it.
/// </summary>
internal interface IStoredBlank
{
    /// <summary>An instance of the type itself, with the default of each field, as in <see cref="StoredDefaults"/>.</summary>
    static abstract object Blank { get; }
}

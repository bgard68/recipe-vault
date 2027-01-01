namespace RecipeVault.Application.Publishing;

/// <summary>A change to one link. What is left out (null, or false for <see cref="Unlink"/>) stays as it is.</summary>
/// <param name="BuiltInId">The id of the app's recipe.</param>
public sealed record BuiltInLinkChange(string BuiltInId)
{
    /// <summary>The owner's recipe that stands for it from now on.</summary>
    public string? RecipeId { get; init; }

    /// <summary>No recipe stands for it from now on. Not together with <see cref="RecipeId"/>.</summary>
    public bool Unlink { get; init; }

    public bool? Hidden { get; init; }

    public string? CopiedPhoto { get; init; }

    /// <summary>Added to those that are there.</summary>
    public IReadOnlyList<string> KeepBoth { get; init; } = [];

    /// <summary>The link after this change; null when nothing is left to say.</summary>
    internal BuiltInLink? ApplyTo(BuiltInLink? link)
    {
        var changed = new BuiltInLink(
            Unlink ? null : RecipeId ?? link?.RecipeId,
            Hidden ?? link?.Hidden ?? false,
            CopiedPhoto ?? link?.CopiedPhoto,
            (link?.KeepBoth ?? []).Union(KeepBoth, StringComparer.Ordinal).ToList());
        return changed is { RecipeId: null, Hidden: false, CopiedPhoto: null, KeepBoth.Count: 0 } ? null : changed;
    }
}

using RecipeVault.Application.Publishing;

namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>
/// One link as both stores keep it: what has nothing to say is left out, except
/// <paramref name="Hidden"/>. Each is a <see cref="StoredDocument{T}"/> of its own, because the links are
/// named by the recipes of the app and not by fields, so the document around them cannot tell what in
/// them it does not know.
/// </summary>
internal sealed record StoredBuiltInLink(string? RecipeId, bool Hidden, string? CopiedPhoto, IReadOnlyList<string>? KeepBoth) : IStoredBlank
{
    public static object Blank => new StoredBuiltInLink(RecipeId: null, Hidden: false, CopiedPhoto: null, KeepBoth: null);

    /// <summary>The links to store. Those that were in <paramref name="before"/> keep the fields this version does not know.</summary>
    public static IReadOnlyDictionary<string, StoredDocument<StoredBuiltInLink>?> From(
        BuiltInLinks links, IReadOnlyDictionary<string, StoredDocument<StoredBuiltInLink>?>? before) =>
        links.Links.ToDictionary(
            entry => entry.Key,
            StoredDocument<StoredBuiltInLink>? (entry) =>
            {
                var link = new StoredBuiltInLink(
                    entry.Value.RecipeId,
                    entry.Value.Hidden,
                    entry.Value.CopiedPhoto,
                    entry.Value.KeepBoth.Count == 0 ? null : entry.Value.KeepBoth);
                return before?.GetValueOrDefault(entry.Key)?.WithValue(link) ?? new StoredDocument<StoredBuiltInLink>(link);
            },
            StringComparer.Ordinal);

    public static IReadOnlyDictionary<string, BuiltInLink> Read(IReadOnlyDictionary<string, StoredDocument<StoredBuiltInLink>?> stored) =>
        stored.Where(entry => entry.Value is not null).ToDictionary(
            entry => entry.Key, entry => entry.Value!.Value.ToLink(), StringComparer.Ordinal);

    private BuiltInLink ToLink() => new(RecipeId, Hidden, CopiedPhoto, KeepBoth ?? []);
}

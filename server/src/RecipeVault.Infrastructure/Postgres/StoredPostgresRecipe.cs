using System.Text;
using System.Text.Json;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// A recipe as a document, and the one way to replace a stored one. Both stores that replace a recipe go
/// through this, so neither can lose the fields this version does not know.
/// </summary>
internal static class StoredPostgresRecipe
{
    /// <summary>Listed by <c>updatedAt</c>. Without what a newer version of the app kept: for a recipe that starts afresh.</summary>
    public static DocumentWrite New(Recipe recipe) => Write(new StoredDocument<Recipe>(recipe));

    /// <summary>A document that is a recipe of <paramref name="userId"/>, or an <see cref="ArgumentException"/>.</summary>
    public static IReadOnlyList<DocumentWrite> NewOf(string userId, IReadOnlyList<Recipe> recipes)
    {
        if (recipes.Any(recipe => recipe.UserId != userId || ReservedIds.IsReserved(recipe.Id)))
        {
            throw new ArgumentException("Every recipe must belong to the given user and have a recipe id.", nameof(recipes));
        }

        RecipeBatchLimit.EnsureFits(recipes);
        return [.. recipes.Select(New)];
    }

    /// <summary>For a list: the size of its unknown fields is not measured (<see cref="VersionedRecipe.UnknownBytes"/>).</summary>
    public static VersionedRecipe Read(DocumentRow row) => new(Parse(row).Value, row.Version);

    public static VersionedRecipe ReadWhole(DocumentRow row)
    {
        var stored = Parse(row);
        return new VersionedRecipe(stored.Value, row.Version) { UnknownBytes = stored.UnknownBytes };
    }

    /// <summary>
    /// Locks the recipe and replaces it if it is still at <paramref name="version"/>. The first step of any
    /// transaction that changes a recipe: what belongs to the recipe is changed after it.
    /// </summary>
    /// <exception cref="RecipeTooLargeException">It would not fit; nothing was changed.</exception>
    public static async Task<ReplaceOutcome> ReplaceAsync(
        DocumentWriter documents, Recipe recipe, string version, CancellationToken cancellationToken)
    {
        if (ReservedIds.IsReserved(recipe.Id) || await documents.LockAtAsync(recipe.Id, version, cancellationToken) is not { } locked)
        {
            return ReplaceOutcome.NotFound;
        }

        if (locked.Row is not { } row)
        {
            return ReplaceOutcome.Conflict;
        }

        var document = Write(Parse(row).WithValue(recipe));
        return await documents.ReplaceAsync(document, version, cancellationToken)
            ? ReplaceOutcome.Replaced(recipe, document.Version)
            : throw new InvalidOperationException("A locked recipe was changed by somebody else.");
    }

    private static DocumentWrite Write(StoredDocument<Recipe> recipe)
    {
        var json = JsonSerializer.Serialize(recipe, RecipeJson.Options);
        RecipeBatchLimit.EnsureRecipeFits(Encoding.UTF8.GetByteCount(json));
        return new DocumentWrite(recipe.Value.Id, DocumentTypes.Recipe, json, SortKey: recipe.Value.UpdatedAt);
    }

    private static StoredDocument<Recipe> Parse(DocumentRow row) =>
        JsonSerializer.Deserialize<StoredDocument<Recipe>>(row.Body, RecipeJson.Options)
        ?? throw new InvalidDataException("PostgreSQL returned an empty recipe document.");
}

using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// "Delete all my data" for the recipes in PostgreSQL: all of them in one transaction, each with its
/// picture. Only the pictures of the recipes it deleted, because one saved meanwhile may belong to a recipe
/// made meanwhile. Pictures left from before go with the caller's own clean-up.
/// </summary>
internal sealed class PostgresRecipeEraser(PostgresDatabase database) : IRecipeEraser
{
    public Task<int> DeleteAllRecipesAsync(string userId, CancellationToken cancellationToken) =>
        database.WriteAsync(
            userId,
            async (documents, token) =>
            {
                var recipes = await documents.DeleteKindAsync(DocumentTypes.Recipe, token);
                await documents.DeleteManyAsync(recipes.Select(RecipePhotoIds.RecordId), token);
                return recipes.Count;
            },
            cancellationToken);
}

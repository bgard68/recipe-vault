using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// Deleted recipes in PostgreSQL, in their owner's partition (<see cref="PostgresDeletedRecipeDocuments"/>).
/// This lists and finds them; <see cref="PostgresDeletedRecipeMove"/>, <see cref="PostgresDeletedRecipeRestore"/>
/// and <see cref="PostgresDeletedRecipeRemoval"/> change them, each in one transaction that starts by locking
/// what it is about, so that of two at once the second sees what the first one did.
/// <para>
/// Listing and finding return expired ones too, as the port says. Nothing else takes one for a living one.
/// </para>
/// </summary>
internal sealed class PostgresDeletedRecipeStore(PostgresDatabase database, TimeProvider clock) : IDeletedRecipeStore
{
    private readonly PostgresDeletedRecipeMove _move = new(database);
    private readonly PostgresDeletedRecipeRestore _restore = new(database, clock);
    private readonly PostgresDeletedRecipeRemoval _removal = new(database);

    public Task<MoveOutcome> MoveAsync(
        string userId, string recipeId, string? version, DateTimeOffset now, CancellationToken cancellationToken) =>
        _move.MoveAsync(userId, recipeId, version, now, cancellationToken);

    public async Task<IReadOnlyList<DeletedRecipe>> ListAsync(string userId, CancellationToken cancellationToken)
    {
        var headers = await database.ReadAsync(
            userId,
            async (documents, token) =>
                await documents.ListAlsoExpiredAsync(DeletedDocTypes.Header, token)
                    .Select(row => PostgresDeletedRecipeDocuments.EntryOf(PostgresDeletedRecipeDocuments.Parse<DeletedHeaderDocument>(row)))
                    .ToListAsync(token),
            cancellationToken);

        // The database's order has the ids the other way round, for recipes deleted in the same millisecond.
        return [.. headers.OrderByDescending(h => h.DeletedAt, StringComparer.Ordinal).ThenBy(h => h.Id, StringComparer.Ordinal)];
    }

    public Task<DeletedRecipeFound?> FindAsync(string userId, string deletedId, CancellationToken cancellationToken) =>
        PostgresDeletedRecipeDocuments.IsDeletedId(deletedId)
            ? database.ReadAsync(userId, (documents, token) => FindAsync(documents, deletedId, token), cancellationToken)
            : Task.FromResult<DeletedRecipeFound?>(null);

    public Task<RestoreOutcome> TryRestoreAsync(
        string userId, string deletedId, DeletedRecipeFound found, string asId, CancellationToken cancellationToken) =>
        _restore.TryRestoreAsync(userId, deletedId, found, asId, cancellationToken);

    public Task RemoveAsync(string userId, string deletedId, CancellationToken cancellationToken) =>
        _removal.RemoveAsync(userId, deletedId, cancellationToken);

    public Task RemoveAllAsync(string userId, CancellationToken cancellationToken) =>
        _removal.RemoveAllAsync(userId, cancellationToken);

    private static async Task<DeletedRecipeFound?> FindAsync(DocumentReader documents, string deletedId, CancellationToken cancellationToken)
    {
        // Twice: a restore that commits between the two reads takes the body away and leaves its marker.
        for (var attempt = 0; attempt < 2; attempt++)
        {
            if (await documents.FindAlsoExpiredAsync(deletedId, cancellationToken) is not { } row)
            {
                return null;
            }

            if (PostgresDeletedRecipeDocuments.IsMarker(row))
            {
                var marker = PostgresDeletedRecipeDocuments.Parse<DeletedMarkerDocument>(row);
                return new DeletedRecipeFound(null, null, new RestoredRecipe(marker.RecipeId, marker.NewId), row.Version);
            }

            if (await documents.FindAlsoExpiredAsync(PostgresDeletedRecipeDocuments.BodyId(deletedId), cancellationToken) is { } body)
            {
                var header = PostgresDeletedRecipeDocuments.Parse<DeletedHeaderDocument>(row);
                var recipe = StoredDocument<Recipe>.Read(
                    PostgresDeletedRecipeDocuments.Parse<DeletedBodyDocument>(body).Recipe).Value;
                return new DeletedRecipeFound(
                    PostgresDeletedRecipeDocuments.EntryOf(header),
                    new DeletedRecipeContent(recipe, header.PhotoHash is not null),
                    null,
                    row.Version);
            }
        }

        // A header alone, whose body was purged or deleted just before it: nothing to bring back.
        return null;
    }
}

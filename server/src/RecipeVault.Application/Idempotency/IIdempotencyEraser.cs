namespace RecipeVault.Application.Idempotency;

/// <summary>
/// Deletes every Idempotency-Key record of one user, for "delete all my data". Kept apart from
/// <see cref="IIdempotencyStore"/> because only that one use case needs it.
/// </summary>
public interface IIdempotencyEraser
{
    /// <summary>
    /// Deletes every Idempotency-Key record <paramref name="userId"/> has, whatever its state, and
    /// returns how many this call deleted. Never touches a recipe or any other record.
    /// </summary>
    Task<int> DeleteAllRecordsAsync(string userId, CancellationToken cancellationToken);
}

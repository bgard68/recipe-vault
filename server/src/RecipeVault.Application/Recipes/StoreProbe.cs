namespace RecipeVault.Application.Recipes;

/// <summary>
/// One cheap read that shows the recipe store can be reached. Its own use case so the web layer can
/// ask without taking the store port itself, and without naming a real user.
/// </summary>
public sealed class StoreProbe(IRecipeRepository repository)
{
    /// <summary>
    /// The user id the probe reads as. No account has it (Entra user ids are GUIDs or opaque
    /// subject ids), and the probe only ever reads, so it touches nobody's recipes.
    /// </summary>
    public const string ProbeUserId = "store-check";

    /// <summary>
    /// Completes when the store answered; throws whatever the store threw otherwise. A count rather
    /// than a read by id, because reading an absent id answers "not found" the same way whether the
    /// recipe or the whole container is missing, and a missing container must not pass.
    /// </summary>
    public async Task ReadAsync(CancellationToken cancellationToken) =>
        _ = await repository.CountByUserAsync(ProbeUserId, cancellationToken);
}

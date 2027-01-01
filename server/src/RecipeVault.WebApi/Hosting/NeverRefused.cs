namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Endpoint metadata: lets a user delete or stop sharing however much was read from the database for them today
/// (<see cref="CallerTrafficLimit"/>). Only for a route that reads next to nothing when it is called again and
/// again, because nothing else limits how much it reads. A DELETE without it is refused like a save.
/// </summary>
internal sealed record NeverRefused;

namespace RecipeVault.WebApi.Http;

/// <summary>
/// Endpoint metadata: a 503 because the store is unavailable tells the caller to come back after
/// <paramref name="Seconds"/>. Endpoints without it send no <c>Retry-After</c> with a 503, and the web
/// app waits as long as it thinks fit.
/// </summary>
internal sealed record RetryAfterWhenUnavailable(int Seconds);

using System.Text.Json.Serialization;
using RecipeVault.Domain.Recipes;
using RecipeVault.WebApi.Auth;

namespace RecipeVault.WebApi.Endpoints;

/// <summary>
/// The body of <c>GET /api/recipes</c>, paged or not. <c>continuationToken</c> is always present:
/// the token for the next page, or null for the last page and for the unpaged list. It is written
/// even when null, which the API's JSON options otherwise leave out, so a client can tell "no more"
/// from an older API without the field.
/// </summary>
internal sealed record RecipeListResponse(
    [property: JsonPropertyName("storage")] string Storage,
    [property: JsonPropertyName("user")] ClientUser User,
    [property: JsonPropertyName("recipes")] IReadOnlyList<Recipe> Recipes,
    [property: JsonPropertyName("etags")] IReadOnlyDictionary<string, string> ETags,
    [property: JsonPropertyName("continuationToken"), JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? ContinuationToken);

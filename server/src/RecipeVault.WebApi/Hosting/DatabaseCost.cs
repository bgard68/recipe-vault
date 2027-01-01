using System.Globalization;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.WebApi.Http;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// The most that a request can read from the database, as far as that can be told before it runs. Most read far
/// less. It is held against the caller only while the request runs (<see cref="CallerTurns"/>); what counts for
/// the day is what was really read.
/// </summary>
/// <param name="Bytes">For one attempt.</param>
/// <param name="Edits">
/// The id of the recipe that it changes, or null. Two changes of the same recipe at the same moment cannot both
/// be made on what they have read, so one of them reads again, up to three times in all.
/// </param>
internal readonly record struct DatabaseCost(long Bytes, string? Edits = null)
{
    /// <summary>With what the protocol adds.</summary>
    public const long WholeAccount = RecipeStorageLimit.MaxBytesPerUser + 1_000_000;

    public const long OneRecipe = RecipeBatchLimit.MaxBatchBytes + 100_000;

    /// <summary>Once to change it, or its photo, and once more under the lock.</summary>
    private const long OneEdit = 2 * OneRecipe;

    /// <summary>The deleted one twice, the one that may have its id, and the pictures.</summary>
    private const long OneRestore = 4 * OneRecipe;

    private static readonly PathString Publications = "/api/publications";
    private static readonly PathString Import = "/api/recipes/import";
    private static readonly PathString Samples = "/api/recipes/samples";

    public static DatabaseCost Of(HttpContext context, DailyByteKind kind)
    {
        var request = context.Request;
        return kind switch
        {
            DailyByteKind.Lists => new(OfList(request.Query)),

            // Both read many recipes at once: those of the earlier import, and those that are published.
            _ when request.Path.StartsWithSegments(Publications) || request.Path.StartsWithSegments(Samples) => new(WholeAccount),
            _ when request.Path.StartsWithSegments(Import) && request.Headers.ContainsKey(IdempotencyKeyHeader.Name) => new(WholeAccount),

            // Also a photo, which is only shown when the recipe has it, and a shared link, which opens one recipe.
            _ when HttpMethods.IsGet(request.Method) || context.GetRouteValue("id") is not string => new(OneRecipe),
            _ when HttpMethods.IsPut(request.Method) || HttpMethods.IsDelete(request.Method) => new(OneEdit, (string)context.GetRouteValue("id")!),
            _ when request.Path.Value!.EndsWith("/restore", StringComparison.OrdinalIgnoreCase) => new(OneRestore),
            _ => new(OneEdit),
        };
    }

    /// <summary>A page reads one recipe more than it shows. One that is also filtered reads on until it is full.</summary>
    private static long OfList(IQueryCollection query) =>
        query.Keys.All(key => key is "limit" or "continuation")
        && int.TryParse(query["limit"].FirstOrDefault(), NumberStyles.None, CultureInfo.InvariantCulture, out var limit)
            ? Math.Min((limit + 1L) * OneRecipe, WholeAccount)
            : WholeAccount;
}

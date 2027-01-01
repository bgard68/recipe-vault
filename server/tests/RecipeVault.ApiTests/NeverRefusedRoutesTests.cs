using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// Which routes go on whatever was read from the database today. Each route that deletes has to be in one of the
/// two lists, so that a new one is decided on. It may be in the first only when it reads next to nothing however
/// often it is called, also for a large recipe: show that in the PostgreSQL tests (DeleteUsageTests).
/// </summary>
public sealed class NeverRefusedRoutesTests
{
    private static readonly string[] NeverRefused =
    [
        "/api/deleted-recipes",
        "/api/deleted-recipes/{id}",
        "/api/me/data",
        "/api/recipes/{id}",
        "/api/recipes/{id}/publication",
        "/api/recipes/{id}/share",
        "/api/shares",
    ];

    /// <summary>Like a save: the answer is the recipe, so it is read each time.</summary>
    private static readonly string[] RefusedLikeASave = ["/api/recipes/{id}/photo"];

    [Fact]
    public void Every_route_that_deletes_is_in_one_list_and_is_what_the_list_says()
    {
        using var api = TestApi.LocalDev();
        var all = api.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>().ToList();
        var deletes = all
            .Where(e => e.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods.Contains(HttpMethods.Delete) == true)
            .ToLookup(IsNeverRefused, PathOf);

        Assert.Equal(NeverRefused, deletes[true].Order(StringComparer.Ordinal));
        Assert.Equal(RefusedLikeASave, deletes[false].Order(StringComparer.Ordinal));

        // Nothing else has it, and no route answers to every method, which would be a DELETE too.
        Assert.Equal(NeverRefused.Length, all.Count(IsNeverRefused));
        Assert.DoesNotContain(
            all,
            e => PathOf(e).StartsWith("/api", StringComparison.Ordinal)
                && e.Metadata.GetMetadata<IHttpMethodMetadata>() is not { HttpMethods.Count: > 0 });
    }

    private static bool IsNeverRefused(Endpoint endpoint) => endpoint.Metadata.GetMetadata<NeverRefused>() is not null;

    private static string PathOf(RouteEndpoint endpoint) => "/" + endpoint.RoutePattern.RawText!.Trim('/');
}

using System.Net;
using Azure.Identity;
using Microsoft.Extensions.Logging;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// A database that cannot even be asked (its address not found, no credential for it) is a 503 like
/// any other outage, which the web app sends again; and what the log says of it.
/// </summary>
public sealed class StoreUnreachableTests
{
    public static TheoryData<Exception, LogLevel> Faults => new()
    {
        { new HttpRequestException("secret-host refused"), LogLevel.Warning },
        { new AuthenticationFailedException("secret-identity failed"), LogLevel.Error },
        { new CredentialUnavailableException("secret-identity missing"), LogLevel.Error },
    };

    [Theory]
    [MemberData(nameof(Faults))]
    public async Task It_is_a_503_logged_once_by_the_type_of_the_fault_alone(Exception fault, LogLevel level)
    {
        using var api = TestApi.LocalDevBehindCosmosBoundary();
        api.Repository.FailWith = fault;

        var response = await api.Client.GetAsync("/api/recipes");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal(
            "{\"error\":\"The service is temporarily unavailable. Please try again shortly.\"}",
            await response.Content.ReadAsStringAsync());
        var entry = Assert.Single(
            api.Logs.GetSnapshot(),
            r => r.Level >= LogLevel.Warning && !r.Message.Contains("sign-in bypass", StringComparison.Ordinal));
        Assert.Equal(level, entry.Level);
        Assert.Contains(fault.GetType().Name, entry.Message);
        Assert.Contains("503", entry.Message);
        Assert.Null(entry.Exception);
        Assert.DoesNotContain("secret", entry.Message);
    }

    /// <summary>Never a 429: the web app would take the 404 of its next try for somebody else's delete.</summary>
    [Fact]
    public async Task A_delete_whose_clean_up_is_throttled_is_a_503_and_then_a_404()
    {
        using var api = TestApi.LocalDev();
        api.Repository.Add(InMemoryRecipeRepository.Sample(LocalDevUserId, "r-1"));
        api.ShareStore.Before = _ => Task.FromException(
            new RecipeStoreException(RecipeStoreFailureKind.Throttled, null, null, new IOException("Simulated.")));

        var first = await api.Client.DeleteAsync("/api/recipes/r-1");
        api.ShareStore.Before = null;
        var second = await api.Client.DeleteAsync("/api/recipes/r-1");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, first.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, second.StatusCode);
        Assert.Empty(api.Repository.All);
    }

    private const string LocalDevUserId = RecipeVault.Application.LocalDevUser.UserId;
}

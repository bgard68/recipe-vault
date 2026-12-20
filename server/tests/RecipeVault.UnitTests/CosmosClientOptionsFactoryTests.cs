using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The Cosmos client the API builds: a throttled request is retried once, for at most 5 s, so the
/// 429 reaches the API's own 429 + Retry-After answer quickly instead of after the SDK default
/// (9 retries, up to 30 s).
/// </summary>
public sealed class CosmosClientOptionsFactoryTests
{
    [Fact]
    public void A_throttled_request_is_retried_once_for_at_most_five_seconds()
    {
        var options = CosmosClientOptionsFactory.Create();

        Assert.Equal(1, options.MaxRetryAttemptsOnRateLimitedRequests);
        Assert.Equal(TimeSpan.FromSeconds(5), options.MaxRetryWaitTimeOnRateLimitedRequests);
    }

    [Fact]
    public void The_client_keeps_its_name_and_the_recipe_json_serializer()
    {
        var options = CosmosClientOptionsFactory.Create();

        Assert.Equal("RecipeVault", options.ApplicationName);
        Assert.Same(RecipeJson.Options, options.UseSystemTextJsonSerializerWithOptions);
    }

    [Fact]
    public void Every_call_builds_its_own_options()
    {
        Assert.NotSame(CosmosClientOptionsFactory.Create(), CosmosClientOptionsFactory.Create());
    }
}

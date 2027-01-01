using Xunit;
using static RecipeVault.PostgresApiTests.PostgresApi;

namespace RecipeVault.PostgresApiTests;

/// <summary>
/// A database that does not answer must not hold up what needs none (PostgresThreads). Only the setting is tested:
/// how long requests wait without it depends on how many threads the process has started before, so a test of that
/// passes without it too, now and then.
/// </summary>
public sealed class ThreadTests
{
    /// <summary>Nothing else in this process sets it. With 32 processors or more it is so by itself.</summary>
    [Fact]
    public async Task The_app_lets_at_least_32_threads_start_at_once()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var api = await StartAsync(database);

        ThreadPool.GetMinThreads(out var workers, out _);

        Assert.InRange(workers, 32, int.MaxValue);
    }
}

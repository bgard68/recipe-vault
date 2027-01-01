using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.Postgres.Backup;
using RecipeVault.PostgresTests.Backup;
using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>
/// The minimum of the thread pool belongs to the whole process, so nothing here changes it: what would be set is
/// only written down. That the app really sets it is in RecipeVault.PostgresApiTests. No database is needed.
/// </summary>
public sealed class PostgresThreadsTests
{
    private readonly List<(int Workers, int Io)> _set = [];

    private PostgresThreads Threads(int workers, int io, bool isAccepted = true) => new(
        () => (workers, io),
        (newWorkers, newIo) =>
        {
            _set.Add((newWorkers, newIo));
            return isAccepted;
        });

    [Theory]
    [InlineData(1, 32)]
    [InlineData(32, 32)]
    [InlineData(64, 64)]
    public void The_minimum_is_raised_to_32_and_never_lowered_and_that_for_io_stays(int before, int after)
    {
        var log = new KeptLog();

        Threads(before, io: 3).Reserve(log.For<PostgresThreads>());

        Assert.Equal([(after, 3)], _set);
        Assert.Empty(log.Entries);
    }

    [Fact]
    public void A_minimum_that_is_refused_is_logged_as_a_warning()
    {
        var log = new KeptLog();

        Threads(1, io: 1, isAccepted: false).Reserve(log.For<PostgresThreads>());

        Assert.Equal(LogLevel.Warning, Assert.Single(log.Entries).Level);
    }

    /// <summary>More than the connections, which can block a thread each.</summary>
    [Fact]
    public void Most_of_the_threads_stay_free_for_requests() =>
        Assert.InRange(PostgresThreads.MinWorkers, 2 * PostgresConnections.MaxPoolSize, 100);

    [Theory]
    [InlineData("Postgres", 1)]
    [InlineData("Cosmos", 0)]
    [InlineData("LocalFile", 0)]
    public void Only_with_postgres_is_it_set_and_once(string provider, int times)
    {
        var services = new ServiceCollection()
            .AddSingleton<IConfiguration>(new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["Cosmos:Endpoint"] = "https://localhost:8081/",
                    ["Postgres:ConnectionString"] =
                        "Host=db.example;Database=d;Username=u;Password=made-up;SSL Mode=VerifyFull;Channel Binding=Require",
                    ["Database:Provider"] = provider,
                })
                .Build())
            .AddSingleton(TimeProvider.System)
            .AddInfrastructure(Path.Combine(Path.GetTempPath(), $"rv-unused-{Guid.NewGuid():N}.json"))
            .AddSingleton(Threads(1, io: 1));
        using var app = services.BuildServiceProvider();

        // Everything that is taken from the chosen database, as the app does at its start. Nothing connects.
        var ports = services
            .Select(service => service.ServiceType)
            .Where(type => type.IsInterface && type.Assembly == typeof(IRecipeRepository).Assembly)
            .ToList();
        Assert.Contains(typeof(IRecipeRepository), ports);
        foreach (var type in ports.Append(typeof(BackupStatus)))
        {
            app.GetRequiredService(type);
        }

        Assert.Equal(times, _set.Count);
    }
}

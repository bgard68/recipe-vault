using System.Diagnostics.Metrics;
using Npgsql;
using RecipeVault.Infrastructure.PostgresUsage;
using Xunit;

namespace RecipeVault.UnitTests;

public sealed class PostgresTrafficMeterTests
{
    /// <summary>Fails when a new version of the driver names its count differently: the day's limit would then never be reached.</summary>
    [Fact]
    public async Task The_driver_still_offers_the_count_under_this_name()
    {
        // Connects to nothing: the count is offered as soon as there are connections to be made.
        await using var source = NpgsqlDataSource.Create("Host=localhost;Port=1;Username=nobody");
        using var meter = new PostgresTrafficMeter(_ => { });

        Assert.True(meter.IsCounting);
    }

    [Fact]
    public void Only_the_drivers_count_of_bytes_read_is_taken()
    {
        var read = 0L;
        using var meter = new PostgresTrafficMeter(bytes => Interlocked.Add(ref read, bytes));
        using var driver = new Meter(PostgresTrafficMeter.DriverMeter);
        using var other = new Meter("RecipeVault.Other");

        driver.CreateCounter<long>(PostgresTrafficMeter.BytesRead).Add(1_000);
        driver.CreateCounter<int>(PostgresTrafficMeter.BytesRead).Add(200);
        driver.CreateCounter<long>("db.client.operation.npgsql.bytes_written").Add(7);
        other.CreateCounter<long>(PostgresTrafficMeter.BytesRead).Add(7);

        Assert.Equal(1_200, Interlocked.Read(ref read));
    }
}

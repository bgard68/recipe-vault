using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// <c>X-Backup</c> on the health endpoint when the database is not PostgreSQL. An alert reads it, so it has to be
/// there always. What it says with PostgreSQL is in RecipeVault.PostgresApiTests, in a file of the same name.
/// </summary>
public sealed class BackupHeaderTests
{
    [Theory]
    [InlineData("GET")]
    [InlineData("HEAD")]
    public async Task Without_PostgreSQL_it_says_off_to_everybody(string method)
    {
        using var api = TestApi.Create("Production");

        using var health = await api.Client.SendAsync(new HttpRequestMessage(new HttpMethod(method), "/api/health"));

        Assert.Equal(["off"], health.Headers.GetValues("X-Backup"));
    }

    /// <summary>A slip in a setting of the backups, which are not even made here, must not take the health page down.</summary>
    [Theory]
    [InlineData("Cosmos")]
    [InlineData("LocalFile")]
    public async Task A_setting_that_is_no_number_does_not_stop_it(string provider)
    {
        using var api = TestApi.Create(
            "Production", ("Database:Provider", provider), ("Cosmos:Endpoint", "https://localhost:1/"), ("Backup:Keep", "abc"));

        using var health = await api.Client.GetAsync(new Uri("/api/health", UriKind.Relative));

        Assert.Equal(System.Net.HttpStatusCode.OK, health.StatusCode);
        Assert.Equal(["off"], health.Headers.GetValues("X-Backup"));
    }
}

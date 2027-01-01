using Microsoft.Extensions.Configuration;
using RecipeVault.Infrastructure;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// Which database <c>Database:Provider</c> chooses, and every refusal. Above all: on App Service
/// nothing unclear ends in another database than the one asked for, and no message quotes a value.
/// </summary>
public sealed class DatabaseSelectionTests
{
    private const string Endpoint = "https://made-up-account.example/";
    private const string Password = "made-up-password";
    private const string Secure = $"Host=db.example;Database=d;Username=u;Password={Password};SSL Mode=VerifyFull;Channel Binding=Require";

    private static DatabaseChoice Choose(string? provider, string? endpoint, string? connection, bool hosted = true) =>
        DatabaseSelection.Choose(new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Database:Provider"] = provider,
                ["Cosmos:Endpoint"] = endpoint,
                ["Postgres:ConnectionString"] = connection,
                ["WEBSITE_SITE_NAME"] = hosted ? "made-up-site" : null,
            })
            .Build());

    /// <summary>The message of the refusal, after checking that it and its causes quote no value.</summary>
    private static string Refusal(string? provider, string? endpoint, string? connection, bool hosted = true)
    {
        var error = Assert.Throws<InvalidOperationException>(() => Choose(provider, endpoint, connection, hosted));
        foreach (var value in new[] { Endpoint, Password, "db.example", "made-up-site" })
        {
            Assert.DoesNotContain(value, error.ToString(), StringComparison.Ordinal);
        }

        return error.Message;
    }

    [Theory]
    [InlineData("Cosmos", DatabaseProvider.Cosmos)]
    [InlineData(" cosmos ", DatabaseProvider.Cosmos)]
    [InlineData("Postgres", DatabaseProvider.Postgres)]
    [InlineData("POSTGRES", DatabaseProvider.Postgres)]
    public void On_app_service_the_named_database_is_used_whatever_else_is_configured(string name, DatabaseProvider expected) =>
        Assert.Equal(new DatabaseChoice(expected, IsAssumed: false), Choose(name, Endpoint, Secure));

    /// <summary>The live app before the setting exists: its next release has to start.</summary>
    [Theory]
    [InlineData(null, null)]
    [InlineData("", "")]
    [InlineData("  ", " ")]
    public void On_app_service_a_cosmos_endpoint_alone_still_means_cosmos(string? provider, string? connection) =>
        Assert.Equal(new DatabaseChoice(DatabaseProvider.Cosmos, IsAssumed: true), Choose(provider, Endpoint, connection));

    /// <summary>The setting got lost after the move to PostgreSQL: not back to the old data.</summary>
    [Theory]
    [InlineData(null, Endpoint)]
    [InlineData("", Endpoint)]
    [InlineData(" ", null)]
    public void On_app_service_a_missing_provider_is_refused_once_there_is_a_postgres_connection(string? provider, string? endpoint) =>
        Assert.Equal(DatabaseSelection.MissingProviderMessage, Refusal(provider, endpoint, Secure));

    [Theory]
    [InlineData("Postgress")]
    [InlineData("PostgreSQL")]
    [InlineData("0")]
    [InlineData("1")]
    [InlineData("Cosmos,Postgres")]
    [InlineData(Secure)]
    public void An_unknown_provider_is_refused_everywhere(string name)
    {
        Assert.Equal(DatabaseSelection.UnknownProviderMessage, Refusal(name, Endpoint, Secure));
        Assert.Equal(DatabaseSelection.UnknownProviderMessage, Refusal(name, Endpoint, Secure, hosted: false));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("  ")]
    public void A_named_database_that_is_not_configured_is_refused_everywhere(string? missing)
    {
        foreach (var hosted in new[] { true, false })
        {
            Assert.Equal(DatabaseSelection.MissingConnectionStringMessage, Refusal("Postgres", Endpoint, missing, hosted));
            Assert.Equal(DatabaseSelection.MissingCosmosEndpointMessage, Refusal("Cosmos", missing, Secure, hosted));
        }
    }

    [Theory]
    [InlineData(null, DatabaseProvider.LocalFile)]
    [InlineData(Endpoint, DatabaseProvider.Cosmos)]
    public void Elsewhere_a_missing_provider_means_what_it_did_before(string? endpoint, DatabaseProvider expected)
    {
        Assert.Equal(new DatabaseChoice(expected, IsAssumed: true), Choose(null, endpoint, null, hosted: false));
        Assert.Equal(new DatabaseChoice(expected, IsAssumed: true), Choose(null, endpoint, Secure, hosted: false));
    }

    [Fact]
    public void Elsewhere_the_local_file_can_be_named_beside_a_cosmos_endpoint() =>
        Assert.Equal(DatabaseProvider.LocalFile, Choose("LocalFile", Endpoint, Secure, hosted: false).Provider);

    [Theory]
    [InlineData("")]
    [InlineData(";SSL Mode=Disable;Channel Binding=Require")]
    [InlineData(";SSL Mode=Allow;Channel Binding=Require")]
    [InlineData(";SSL Mode=Prefer;Channel Binding=Require")]
    [InlineData(";SSL Mode=Require;Channel Binding=Require")]
    [InlineData(";SSL Mode=VerifyCA;Channel Binding=Require")]
    [InlineData(";Channel Binding=Require")]
    [InlineData(";SSL Mode=VerifyFull")]
    [InlineData(";SSL Mode=VerifyFull;Channel Binding=Prefer")]
    [InlineData(";SSL Mode=VerifyFull;Channel Binding=Disable")]
    [InlineData(";SSL Mode=VerifyFull;Channel Binding=Require;SSL Mode=Require")]
    public void On_app_service_weaker_tls_is_refused_and_elsewhere_allowed(string security)
    {
        var connection = $"Host=db.example;Username=u;Password={Password}{security}";

        Assert.Equal(PostgresConnectionCheck.WeakTransportMessage, Refusal("Postgres", Endpoint, connection));
        Assert.Equal(DatabaseProvider.Postgres, Choose("Postgres", null, connection, hosted: false).Provider);
    }

    [Theory]
    [InlineData($"postgresql://u:{Password}@db.example/d?sslmode=verify-full")]
    [InlineData($"Host=db.example;{Password}=x")]
    [InlineData($"Host=db.example;Port={Password}")]
    [InlineData($"Host=db.example;SSL Mode={Password}")]
    [InlineData($"Host=db.example;Port=99999999999999;Password={Password}")]
    [InlineData($"Host=db.example;Password=\"{Password}")]
    [InlineData(Password)]
    public void A_connection_string_the_driver_cannot_read_is_refused_without_quoting_it(string connection)
    {
        Assert.Equal(PostgresConnectionCheck.UnreadableMessage, Refusal("Postgres", Endpoint, connection));
        Assert.Equal(PostgresConnectionCheck.UnreadableMessage, Refusal("Postgres", Endpoint, connection, hosted: false));
    }
}

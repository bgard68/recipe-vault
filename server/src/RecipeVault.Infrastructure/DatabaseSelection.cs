using Microsoft.Extensions.Configuration;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.Postgres;

namespace RecipeVault.Infrastructure;

/// <summary>The databases the app can keep its data in; <c>Database:Provider</c> names one of them.</summary>
public enum DatabaseProvider
{
    Cosmos,
    Postgres,
    LocalFile,
}

/// <summary>
/// The chosen database. <paramref name="IsAssumed"/> is true when <c>Database:Provider</c> is missing
/// and the choice follows from what else is set.
/// </summary>
public sealed record DatabaseChoice(DatabaseProvider Provider, bool IsAssumed);

/// <summary>
/// Chooses the database from <c>Database:Provider</c>. A named database that is not configured, or a
/// name that is none of the three, throws: the app never goes on with another database than the one
/// asked for, because recipes saved there would be missing from the right one.
/// <para>
/// Without the setting it is Cosmos DB when <c>Cosmos:Endpoint</c> is set and the local file
/// otherwise, as before the setting existed, so an installation from before it keeps starting. On App
/// Service that ends once a PostgreSQL connection is there: a setting that got lost after the move to
/// PostgreSQL must not take the app back to the old data.
/// </para>
/// Every message is a fixed text, so it is safe to log: it names the settings, never their values.
/// </summary>
public static class DatabaseSelection
{
    public const string ProviderSetting = "Database:Provider";

    private const string ConnectionStringSetting = $"{PostgresOptions.SectionName}:{nameof(PostgresOptions.ConnectionString)}";
    private const string CosmosEndpointSetting = $"{CosmosOptions.SectionName}:{nameof(CosmosOptions.Endpoint)}";

    public const string UnknownProviderMessage =
        "Database:Provider is not one of Cosmos, Postgres and LocalFile. Correct it in the app settings.";

    public const string MissingProviderMessage =
        "Database:Provider is not set, but Postgres:ConnectionString is, and the app is running on Azure App Service. " +
        "Which database holds the recipes is not guessed. Set Database:Provider to Postgres or to Cosmos in the app settings.";

    public const string MissingConnectionStringMessage =
        "Database:Provider is Postgres, but Postgres:ConnectionString is not set. Set it in the app settings.";

    public const string MissingCosmosEndpointMessage =
        "Database:Provider is Cosmos, but Cosmos:Endpoint is not set. Set it in the app settings.";

    public static DatabaseChoice Choose(IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        var name = configuration[ProviderSetting]?.Trim();
        if (string.IsNullOrEmpty(name))
        {
            return Assume(configuration);
        }

        // By name, not with Enum.TryParse, which also takes "1" and "Cosmos,Postgres".
        if (Is(name, DatabaseProvider.Cosmos))
        {
            return IsSet(configuration, CosmosEndpointSetting)
                ? new DatabaseChoice(DatabaseProvider.Cosmos, IsAssumed: false)
                : throw new InvalidOperationException(MissingCosmosEndpointMessage);
        }

        if (Is(name, DatabaseProvider.Postgres))
        {
            if (!IsSet(configuration, ConnectionStringSetting))
            {
                throw new InvalidOperationException(MissingConnectionStringMessage);
            }

            PostgresConnectionCheck.Check(configuration[ConnectionStringSetting]!, AppServiceHost.IsHosted(configuration));
            return new DatabaseChoice(DatabaseProvider.Postgres, IsAssumed: false);
        }

        // On App Service the local file is refused where its path is asked for (AddInfrastructure).
        return Is(name, DatabaseProvider.LocalFile)
            ? new DatabaseChoice(DatabaseProvider.LocalFile, IsAssumed: false)
            : throw new InvalidOperationException(UnknownProviderMessage);
    }

    private static DatabaseChoice Assume(IConfiguration configuration)
    {
        if (AppServiceHost.IsHosted(configuration) && IsSet(configuration, ConnectionStringSetting))
        {
            throw new InvalidOperationException(MissingProviderMessage);
        }

        return new DatabaseChoice(
            IsSet(configuration, CosmosEndpointSetting) ? DatabaseProvider.Cosmos : DatabaseProvider.LocalFile,
            IsAssumed: true);
    }

    private static bool Is(string name, DatabaseProvider provider) =>
        string.Equals(name, provider.ToString(), StringComparison.OrdinalIgnoreCase);

    private static bool IsSet(IConfiguration configuration, string setting) =>
        !string.IsNullOrWhiteSpace(configuration[setting]);
}

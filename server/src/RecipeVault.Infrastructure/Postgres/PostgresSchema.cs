namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// The SQL that sets a database up, for whoever does that as the set-up user: first
/// <see cref="Tables"/>, then <see cref="AppRole"/>. The app itself never runs either, and its role could not.
/// </summary>
internal static class PostgresSchema
{
    /// <summary>The role the app signs in with.</summary>
    public const string AppRoleName = "recipevault_app";

    public static string Tables => Read("schema.sql");

    public static string AppRole => Read("app-role.sql");

    private static string Read(string name)
    {
        var resource = $"RecipeVault.Infrastructure.Postgres.Sql.{name}";
        using var stream = typeof(PostgresSchema).Assembly.GetManifestResourceStream(resource)
            ?? throw new InvalidOperationException($"The script {name} is missing from the app.");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }
}

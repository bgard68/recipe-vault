namespace RecipeVault.Infrastructure.Postgres;

/// <summary>Bound from the "Postgres" configuration section. The connection string holds a password: never log it.</summary>
public sealed class PostgresOptions
{
    public const string SectionName = "Postgres";

    public string ConnectionString { get; set; } = "";
}

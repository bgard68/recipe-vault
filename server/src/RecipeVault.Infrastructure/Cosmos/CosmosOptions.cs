namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The <c>Cosmos</c> configuration section. Setting <see cref="Endpoint"/> selects Cosmos DB;
/// leaving it empty selects the local JSON file. There is no key: access is Microsoft Entra ID
/// RBAC through <c>DefaultAzureCredential</c> (managed identity in Azure, <c>az login</c> locally).
/// </summary>
public sealed class CosmosOptions
{
    public const string SectionName = "Cosmos";

    public string? Endpoint { get; set; }

    public string? DatabaseId { get; set; }

    public string? ContainerId { get; set; }

    public bool IsConfigured => !string.IsNullOrWhiteSpace(Endpoint);

    public string EffectiveDatabaseId => string.IsNullOrWhiteSpace(DatabaseId) ? "RecipeVaultDb" : DatabaseId.Trim();

    public string EffectiveContainerId => string.IsNullOrWhiteSpace(ContainerId) ? "Recipes" : ContainerId.Trim();
}

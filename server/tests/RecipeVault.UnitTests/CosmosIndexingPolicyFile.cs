using System.Text.Json;

namespace RecipeVault.Tests;

/// <summary>
/// The Cosmos DB indexing policy as deployed: <c>infra/cosmos-indexing-policy.json</c>, which
/// <c>infra/main.bicep</c> loads with <c>loadJsonContent</c>. The one copy of the policy: the
/// unit tests check the queries against it and the emulator tests create their container from it
/// (this file is linked into RecipeVault.CosmosTests).
/// </summary>
public sealed record CosmosIndexingPolicyFile(
    string IndexingMode,
    bool Automatic,
    IReadOnlyList<string> IncludedPaths,
    IReadOnlyList<string> ExcludedPaths)
{
    public const string FileName = "cosmos-indexing-policy.json";

    /// <summary>The repository root: the directory above server/, which holds RecipeVault.slnx.</summary>
    public static string RepositoryRoot()
    {
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            if (File.Exists(Path.Combine(directory.FullName, "RecipeVault.slnx")))
            {
                return directory.Parent?.FullName
                    ?? throw new DirectoryNotFoundException($"{directory.FullName} has no parent.");
            }
        }

        throw new DirectoryNotFoundException($"No RecipeVault.slnx above {AppContext.BaseDirectory}.");
    }

    public static string FilePath() => Path.Combine(RepositoryRoot(), "infra", FileName);

    public static CosmosIndexingPolicyFile Load() => Parse(File.ReadAllText(FilePath()));

    public static CosmosIndexingPolicyFile Parse(string json)
    {
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        return new CosmosIndexingPolicyFile(
            root.GetProperty("indexingMode").GetString() ?? throw new InvalidDataException("indexingMode is null."),
            root.GetProperty("automatic").GetBoolean(),
            Paths(root, "includedPaths"),
            Paths(root, "excludedPaths"));
    }

    private static List<string> Paths(JsonElement root, string name) =>
        root.GetProperty(name).EnumerateArray()
            .Select(entry => entry.GetProperty("path").GetString()
                ?? throw new InvalidDataException($"A path in {name} is null."))
            .ToList();
}

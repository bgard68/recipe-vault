using System.Text.RegularExpressions;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The deployed indexing policy covers every query the API runs. The container indexes only the
/// paths listed in infra/cosmos-indexing-policy.json and excludes the rest (/*); an ORDER BY on a
/// path that is not indexed fails in Cosmos DB, and a filter on one cannot use the index. These
/// tests read the SQL text of every query in the Cosmos store's source and fail if its WHERE or
/// ORDER BY uses a path the policy leaves out, so a new query on a new field cannot ship without
/// its index. No emulator needed.
/// </summary>
public sealed class CosmosIndexingPolicyTests
{
    [Fact]
    public void Main_bicep_deploys_the_policy_file()
    {
        var bicep = File.ReadAllText(Path.Combine(CosmosIndexingPolicyFile.RepositoryRoot(), "infra", "main.bicep"));

        Assert.Matches(
            new Regex(@"indexingPolicy:\s*loadJsonContent\('" + Regex.Escape(CosmosIndexingPolicyFile.FileName) + @"'\)"),
            bicep);
    }

    [Fact]
    public void The_policy_indexes_only_listed_paths()
    {
        var policy = CosmosIndexingPolicyFile.Load();

        Assert.Equal("consistent", policy.IndexingMode);
        Assert.True(policy.Automatic);
        Assert.Contains("/*", policy.ExcludedPaths);
        Assert.DoesNotContain("/*", policy.IncludedPaths);

        // Cosmos always indexes the system properties and refuses a policy that lists one
        // ("The specified path '/id/?' could not be accepted because it overrides system
        // property 'id'", seen on the emulator 2026-12-21), so neither list may name them.
        foreach (var path in SystemPaths)
        {
            Assert.DoesNotContain(path, policy.IncludedPaths);
            Assert.DoesNotContain(path, policy.ExcludedPaths);
        }
    }

    /// <summary>Properties Cosmos always indexes, whatever the policy says.</summary>
    private static readonly string[] SystemPaths = ["/id/?", "/_ts/?"];

    [Fact]
    public void Every_path_a_query_filters_or_sorts_on_is_indexed()
    {
        var policy = CosmosIndexingPolicyFile.Load();
        var queries = CosmosQueries.InSource(CosmosSourceDirectory());

        // The store runs four queries today (list, count, get-many, existing samples). Fewer
        // found means the search below stopped seeing them, not that they went away.
        Assert.True(queries.Count >= 4, $"Found only {queries.Count} queries:{Environment.NewLine}{string.Join(Environment.NewLine, queries)}");

        var missing = queries
            .SelectMany(query => CosmosQueries.FilteredOrSortedPaths(query)
                .Where(path => !IsIndexed(policy, path))
                .Select(path => $"{path} in: {query}"))
            .ToList();

        Assert.True(
            missing.Count == 0,
            $"Add these paths to infra/{CosmosIndexingPolicyFile.FileName} (includedPaths):" +
            Environment.NewLine + string.Join(Environment.NewLine, missing));
    }

    [Fact]
    public void No_query_is_built_by_interpolation_where_the_check_cannot_read_it()
    {
        var interpolated = CosmosQueries.InterpolatedQueries(CosmosSourceDirectory());

        Assert.True(interpolated.Count == 0, "Interpolated query text: " + string.Join(" | ", interpolated));
    }

    [Fact]
    public void Paths_come_from_where_and_order_by_but_not_the_projection()
    {
        const string query =
            "SELECT VALUE c.title FROM c WHERE c.userId = @userId AND NOT IS_DEFINED(c.meta.kind) " +
            "AND ARRAY_CONTAINS(@ids, c.id) ORDER BY c.updatedAt DESC";

        Assert.Equal(
            ["/userId/?", "/meta/kind/?", "/id/?", "/updatedAt/?"],
            CosmosQueries.FilteredOrSortedPaths(query));
    }

    [Fact]
    public void The_search_finds_query_literals_in_code()
    {
        var directory = Directory.CreateTempSubdirectory("rv-cosmos-queries-");
        try
        {
            File.WriteAllText(
                Path.Combine(directory.FullName, "Store.cs"),
                """
                class Store
                {
                    object Q() => new QueryDefinition("SELECT * FROM c WHERE c.userId = @u ORDER BY c.title");
                    string NotAQuery() => "plain text";
                }
                """);

            var queries = CosmosQueries.InSource(directory.FullName);

            Assert.Equal(["SELECT * FROM c WHERE c.userId = @u ORDER BY c.title"], queries);
            Assert.Equal(["/userId/?", "/title/?"], CosmosQueries.FilteredOrSortedPaths(queries[0]));
        }
        finally
        {
            directory.Delete(recursive: true);
        }
    }

    [Fact]
    public void The_search_finds_an_interpolated_query()
    {
        var directory = Directory.CreateTempSubdirectory("rv-cosmos-interpolated-");
        try
        {
            File.WriteAllText(
                Path.Combine(directory.FullName, "Store.cs"),
                """
                class Store
                {
                    object Q() => new QueryDefinition($"SELECT * FROM c WHERE c.docType = '{Kind}'");
                    string NotAQuery() => $"plain {Kind}";
                }
                """);

            Assert.Equal(["SELECT * FROM c WHERE c.docType = '{Kind}'"], CosmosQueries.InterpolatedQueries(directory.FullName));
        }
        finally
        {
            directory.Delete(recursive: true);
        }
    }

    /// <summary>A path is indexed if the policy includes it, or a wildcard parent of it, and does not exclude it.</summary>
    private static bool IsIndexed(CosmosIndexingPolicyFile policy, string path)
    {
        if (SystemPaths.Contains(path))
        {
            return true;
        }

        if (policy.ExcludedPaths.Contains(path))
        {
            return false;
        }

        if (policy.IncludedPaths.Contains(path))
        {
            return true;
        }

        // "/a/b/?" is also covered by an included "/a/b/*" or "/a/*".
        var segments = path.TrimEnd('?').TrimEnd('/').Split('/', StringSplitOptions.RemoveEmptyEntries);
        for (var length = segments.Length; length >= 1; length--)
        {
            if (policy.IncludedPaths.Contains("/" + string.Join('/', segments.Take(length)) + "/*"))
            {
                return true;
            }
        }

        return false;
    }

    private static string CosmosSourceDirectory() =>
        Path.Combine(CosmosIndexingPolicyFile.RepositoryRoot(), "server", "src", "RecipeVault.Infrastructure", "Cosmos");
}

/// <summary>Finds Cosmos DB SQL query text in C# source and the document paths it filters or sorts on.</summary>
internal static partial class CosmosQueries
{
    /// <summary>Every string literal under <paramref name="directory"/> that is a SELECT query.</summary>
    public static IReadOnlyList<string> InSource(string directory) =>
        SourceFiles(directory)
            .SelectMany(root => root.DescendantNodes().OfType<LiteralExpressionSyntax>())
            .Where(literal => literal.IsKind(SyntaxKind.StringLiteralExpression))
            .Select(literal => literal.Token.ValueText)
            .Where(IsQuery)
            .ToList();

    /// <summary>Interpolated strings that look like queries: their paths cannot be read statically.</summary>
    public static IReadOnlyList<string> InterpolatedQueries(string directory) =>
        SourceFiles(directory)
            .SelectMany(root => root.DescendantNodes().OfType<InterpolatedStringExpressionSyntax>())
            .Select(node => node.Contents.ToString())
            .Where(IsQuery)
            .ToList();

    /// <summary>
    /// The paths in the WHERE and ORDER BY clauses, as index paths ("c.a.b" becomes "/a/b/?"), in
    /// order of first use. The SELECT list is left out: a projection does not use the index.
    /// </summary>
    public static IReadOnlyList<string> FilteredOrSortedPaths(string query)
    {
        var where = WhereClause().Match(query);
        if (!where.Success)
        {
            return [];
        }

        return DocumentProperty().Matches(query[where.Index..])
            .Select(match => "/" + match.Groups[1].Value.Replace('.', '/') + "/?")
            .Distinct(StringComparer.Ordinal)
            .ToList();
    }

    private static bool IsQuery(string text) =>
        text.TrimStart().StartsWith("SELECT ", StringComparison.OrdinalIgnoreCase);

    private static IEnumerable<SyntaxNode> SourceFiles(string directory) =>
        Directory.EnumerateFiles(directory, "*.cs", SearchOption.AllDirectories)
            .Select(path => CSharpSyntaxTree.ParseText(File.ReadAllText(path)).GetRoot());

    [GeneratedRegex(@"\b(WHERE|ORDER\s+BY)\b", RegexOptions.IgnoreCase)]
    private static partial Regex WhereClause();

    [GeneratedRegex(@"\bc\.([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)")]
    private static partial Regex DocumentProperty();
}

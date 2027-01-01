using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The stores (Infrastructure's Cosmos, LocalFile and Postgres namespaces, and PostgresUsage beside the
/// last) build on StoredForm, so StoredForm names none of them: a store's own stored type brings its
/// blank along instead (IStoredBlank). Nor do Cosmos and PostgreSQL name each other, or PostgreSQL the
/// local files: what they share is in StoredForm, so that either can go without the other.
/// Read from the source, because all are in one assembly, whose metadata lists no reference
/// between them. A mention in a comment is not a use. A global using would hide one, so
/// Infrastructure may not have one for a store.
/// </summary>
public sealed class StoredFormArchitectureTests
{
    private const string Infrastructure = "RecipeVault.Infrastructure.";

    private static readonly string[] Stores = ["Cosmos", "LocalFile", "Postgres", "PostgresUsage"];

    /// <summary>What the code of a namespace, and of those in it, may not name.</summary>
    private static readonly Dictionary<string, string[]> MayNotName = new()
    {
        ["StoredForm"] = Stores,
        ["Cosmos"] = ["Postgres", "PostgresUsage"],
        ["Postgres"] = ["Cosmos", "LocalFile"],
        ["PostgresUsage"] = ["Cosmos", "LocalFile"],
    };

    [Theory]
    [InlineData("StoredForm", "StoredDefaults.cs")]
    [InlineData("Cosmos", "CosmosRecipeRepository.cs")]
    [InlineData("Postgres", "PostgresRecipeRepository.cs")]
    [InlineData("PostgresUsage", "PostgresShareHashes.cs")]
    public void StoredForm_names_no_store_and_neither_database_names_the_other(string space, string oneOfItsFiles)
    {
        var files = InfrastructureFiles();

        // The walk itself must find the namespace, or an empty list would pass.
        Assert.Contains(files, f => f.Name == Path.Combine(space, oneOfItsFiles) && IsIn(space, Parse(f.Code)));
        var offenders = files.Where(f => f.Name.StartsWith(space + Path.DirectorySeparatorChar, StringComparison.Ordinal) || IsIn(space, Parse(f.Code)))
            .SelectMany(f => StoresNamedIn(f.Code).Select(line => $"{f.Name}:{line}")).ToList();
        Assert.True(
            offenders.Count == 0,
            $"{space} must not name {string.Join(", ", MayNotName[space])}; what they share belongs in StoredForm: {string.Join(", ", offenders)}");
    }

    /// <summary>The rules go by namespace, so a file must be in the one its folder says.</summary>
    [Fact]
    public void Every_file_of_these_folders_is_in_their_namespace()
    {
        Assert.Empty(InfrastructureFiles()
            .Where(f => MayNotName.Keys.Any(space =>
                f.Name.StartsWith(space + Path.DirectorySeparatorChar, StringComparison.Ordinal) && HasTypes(f.Code) && !IsIn(space, Parse(f.Code))))
            .Select(f => f.Name));
    }

    [Fact]
    public void No_global_using_hides_a_store() =>
        Assert.Empty(InfrastructureFiles().Where(f => f.Code.Contains("global using", StringComparison.Ordinal) && StoresNamedIn(f.Code).Count > 0).Select(f => f.Name));

    [Theory]
    [InlineData("StoredForm", "Postgres", true)]
    [InlineData("StoredForm", "PostgresUsage", true)]
    [InlineData("Postgres", "Cosmos", true)]
    [InlineData("Postgres", "LocalFile", true)]
    [InlineData("Postgres.Backup", "Cosmos", true)]
    [InlineData("PostgresUsage", "Cosmos", true)]
    [InlineData("PostgresUsage", "LocalFile", true)]
    [InlineData("Cosmos", "Postgres", true)]
    [InlineData("Cosmos", "PostgresUsage", true)]
    [InlineData("PostgresUsage", "Postgres", false)]
    [InlineData("Postgres", "StoredForm", false)]
    [InlineData("Cosmos", "StoredForm", false)]
    public void The_check_knows_who_may_name_whom(string from, string to, bool reported)
    {
        int[] expected = reported ? [1, 5] : [];

        Assert.Equal(expected, StoresNamedIn($$"""
            using RecipeVault.Infrastructure.{{to}};
            namespace RecipeVault.Infrastructure.{{from}};
            class C
            {
                object _entry = {{to}}.Entry.One;
            }
            """));
    }

    [Fact]
    public void The_check_reports_a_using_and_a_qualified_name_but_no_comment()
    {
        const string code = """
            using RecipeVault.Infrastructure.Cosmos;
            namespace RecipeVault.Infrastructure.StoredForm;
            /// <summary>As <see cref="Cosmos.ShareDocument"/> is.</summary>
            class C
            {
                // LocalFile is only mentioned here.
                object _entry = new LocalFile.Entry();
            }
            """;

        Assert.Equal([1, 7], StoresNamedIn(code));
    }

    [Fact]
    public void The_check_leaves_other_namespaces_alone_except_for_a_global_using()
    {
        Assert.Empty(StoresNamedIn("using RecipeVault.Infrastructure.Cosmos; namespace RecipeVault.Infrastructure;"));
        Assert.Equal([1], StoresNamedIn("global using RecipeVault.Infrastructure.LocalFile;"));
    }

    private static List<(string Name, string Code)> InfrastructureFiles()
    {
        var folder = Path.Combine(CosmosIndexingPolicyFile.RepositoryRoot(), "server", "src", "RecipeVault.Infrastructure");
        return Directory.EnumerateFiles(folder, "*.cs", SearchOption.AllDirectories)
            .Select(path => (Name: Path.GetRelativePath(folder, path), Code: File.ReadAllText(path)))
            .ToList();
    }

    /// <summary>The 1-based line of each use of a store's namespace that the code may not name, or that a global using hides.</summary>
    private static List<int> StoresNamedIn(string code)
    {
        var root = Parse(code);
        var forbidden = MayNotName.Where(rule => IsIn(rule.Key, root)).SelectMany(rule => rule.Value).ToHashSet(StringComparer.Ordinal);
        return root.DescendantNodes()
            .OfType<IdentifierNameSyntax>()
            .Where(name => Stores.Contains(name.Identifier.ValueText))
            .Where(name => forbidden.Contains(name.Identifier.ValueText) || IsInGlobalUsing(name))
            .Select(name => name.GetLocation().GetLineSpan().StartLinePosition.Line + 1)
            .ToList();
    }

    private static bool IsInGlobalUsing(IdentifierNameSyntax name) =>
        name.Ancestors().OfType<UsingDirectiveSyntax>().Any(directive => directive.GlobalKeyword.IsKind(SyntaxKind.GlobalKeyword));

    private static bool IsIn(string space, CompilationUnitSyntax root) =>
        root.DescendantNodes().OfType<BaseNamespaceDeclarationSyntax>()
            .Any(ns => (ns.Name + ".").StartsWith(Infrastructure + space + ".", StringComparison.Ordinal));

    /// <summary>Not so a file of assembly attributes, which has no namespace.</summary>
    private static bool HasTypes(string code) => Parse(code).DescendantNodes().OfType<BaseTypeDeclarationSyntax>().Any();

    private static CompilationUnitSyntax Parse(string code) => CSharpSyntaxTree.ParseText(code).GetCompilationUnitRoot();
}

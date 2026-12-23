using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The stores (Infrastructure's Cosmos and LocalFile namespaces) build on StoredForm, so StoredForm
/// names neither of them: a store's own stored type brings its blank along instead (IStoredBlank).
/// Read from the source, because all three are in one assembly, whose metadata lists no reference
/// between them. A mention in a comment is not a use. A global using would hide one, so
/// Infrastructure may not have one for a store.
/// </summary>
public sealed class StoredFormArchitectureTests
{
    private const string StoredForm = "RecipeVault.Infrastructure.StoredForm";

    private static readonly string[] Stores = ["Cosmos", "LocalFile"];

    [Fact]
    public void StoredForm_names_no_store()
    {
        var folder = Path.Combine(CosmosIndexingPolicyFile.RepositoryRoot(), "server", "src", "RecipeVault.Infrastructure");
        var files = Directory.EnumerateFiles(folder, "*.cs", SearchOption.AllDirectories)
            .Select(path => (Name: Path.GetRelativePath(folder, path), Code: File.ReadAllText(path)))
            .ToList();

        // The walk itself must find the namespace, or an empty list would pass.
        Assert.Contains(files, f => f.Name == Path.Combine("StoredForm", "StoredDefaults.cs") && IsInStoredForm(Parse(f.Code)));
        var offenders = files.SelectMany(f => StoresNamedIn(f.Code).Select(line => $"{f.Name}:{line}")).ToList();
        Assert.True(
            offenders.Count == 0,
            $"StoredForm must not depend on a store, which depends on it: {string.Join(", ", offenders)}");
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

    /// <summary>The 1-based line of each use of a store's namespace that StoredForm's code can see.</summary>
    private static List<int> StoresNamedIn(string code)
    {
        var root = Parse(code);
        return root.DescendantNodes()
            .OfType<IdentifierNameSyntax>()
            .Where(name => Stores.Contains(name.Identifier.ValueText))
            .Where(name => IsInStoredForm(root) || IsInGlobalUsing(name))
            .Select(name => name.GetLocation().GetLineSpan().StartLinePosition.Line + 1)
            .ToList();
    }

    private static bool IsInGlobalUsing(IdentifierNameSyntax name) =>
        name.Ancestors().OfType<UsingDirectiveSyntax>().Any(directive => directive.GlobalKeyword.IsKind(SyntaxKind.GlobalKeyword));

    private static bool IsInStoredForm(CompilationUnitSyntax root) =>
        root.DescendantNodes().OfType<BaseNamespaceDeclarationSyntax>().Any(ns => ns.Name.ToString() == StoredForm);

    private static CompilationUnitSyntax Parse(string code) => CSharpSyntaxTree.ParseText(code).GetCompilationUnitRoot();
}

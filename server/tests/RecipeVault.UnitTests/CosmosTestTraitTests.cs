using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// Every test class in RecipeVault.CosmosTests carries <c>[Trait("Category", "CosmosEmulator")]</c>.
/// scripts/cosmos-tests-in-batches.sh, which CI runs, selects tests by that trait, so a class
/// without it would never run anywhere and nothing would say so. Read from the source, because this
/// project does not reference that one (its tests need an emulator).
/// </summary>
public sealed class CosmosTestTraitTests
{
    [Fact]
    public void Every_Cosmos_test_class_is_in_the_CosmosEmulator_category()
    {
        var folder = Path.Combine(CosmosIndexingPolicyFile.RepositoryRoot(), "server", "tests", "RecipeVault.CosmosTests");
        var classes = Directory.EnumerateFiles(folder, "*.cs", SearchOption.TopDirectoryOnly)
            .SelectMany(path => TestClasses(File.ReadAllText(path)))
            .ToList();

        // The walk itself must find the classes, or an empty list would pass.
        Assert.Contains(classes, c => c.Name == "CosmosRecipeRepositoryTests");
        Assert.Contains(classes, c => c.Name == "SampleSeedingTests");
        var missing = classes.Where(c => !c.HasTrait).Select(c => c.Name).ToList();
        Assert.True(
            missing.Count == 0,
            $"Add [Trait(\"Category\", \"CosmosEmulator\")], or CI never runs them: {string.Join(", ", missing)}");
    }

    [Fact]
    public void The_check_reports_a_class_without_the_trait_or_with_another_one()
    {
        const string code = """
            [Trait("Category", "CosmosEmulator")] public sealed class GoodTests { }
            [Collection("x")] public sealed class ForgottenTests { }
            [Trait("Category", "Other")] public sealed class OtherTests { }
            public sealed class OddlyNamed { [Fact] public void A() { } }
            public sealed class Helper { public void A() { } }
            """;

        Assert.Equal(
            [("GoodTests", true), ("ForgottenTests", false), ("OtherTests", false), ("OddlyNamed", false)],
            TestClasses(code));
    }

    /// <summary>The classes named *Tests, and any other class with a [Fact] or [Theory], each with whether it has the trait.</summary>
    private static List<(string Name, bool HasTrait)> TestClasses(string code) =>
        CSharpSyntaxTree.ParseText(code).GetRoot()
            .DescendantNodes()
            .OfType<ClassDeclarationSyntax>()
            .Where(c => c.Identifier.ValueText.EndsWith("Tests", StringComparison.Ordinal)
                || c.Members.OfType<MethodDeclarationSyntax>().Any(m => Attributes(m).Any(a => a.Name.ToString() is "Fact" or "Theory")))
            .Select(c => (c.Identifier.ValueText, Attributes(c).Any(IsEmulatorTrait)))
            .ToList();

    private static IEnumerable<AttributeSyntax> Attributes(MemberDeclarationSyntax member) =>
        member.AttributeLists.SelectMany(list => list.Attributes);

    private static bool IsEmulatorTrait(AttributeSyntax attribute) =>
        attribute.Name.ToString() == "Trait"
        && attribute.ArgumentList is { Arguments: [var name, var value] }
        && name.ToString() == "\"Category\""
        && value.ToString() == "\"CosmosEmulator\"";
}

using System.Reflection;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The Clean Architecture dependency direction, checked on the compiled assemblies: what each
/// layer's metadata actually references, which is what ships. The compiler records only the
/// references the code uses, so this catches a type from the wrong layer or package being used,
/// not an unused PackageReference sitting in a csproj.
/// </summary>
public sealed class LayerDependencyTests
{
    private const string CosmosSdk = "Microsoft.Azure.Cosmos.Client";

    private static readonly Assembly Domain = typeof(Recipe).Assembly;
    private static readonly Assembly Application = typeof(RecipeService).Assembly;
    private static readonly Assembly Infrastructure = typeof(DependencyInjection).Assembly;
    private static readonly Assembly WebApi = typeof(Program).Assembly;

    [Fact]
    public void Domain_references_only_the_base_class_library()
    {
        AssertOnlyAllowed(Domain, IsBaseClassLibrary, "the base class library (System.*)");
    }

    [Fact]
    public void Application_references_only_Domain_and_the_base_class_library()
    {
        AssertOnlyAllowed(
            Application,
            name => IsBaseClassLibrary(name) || name == Domain.GetName().Name,
            "RecipeVault.Domain and the base class library (System.*)");
    }

    [Fact]
    public void Infrastructure_references_neither_WebApi_nor_ASP_NET_Core()
    {
        var offenders = Disallowed(
            Infrastructure,
            name => name != "RecipeVault.WebApi" && !name.StartsWith("Microsoft.AspNetCore", StringComparison.Ordinal));

        Assert.True(
            offenders.Count == 0,
            $"{Infrastructure.GetName().Name} must not depend on the web layer, but references: {string.Join(", ", offenders)}");
    }

    /// <summary>
    /// Cosmos DB failures are translated inside Infrastructure (CosmosStoreFailures) into the
    /// Application's RecipeStoreException; the web layer maps only that, and never handles a
    /// Cosmos SDK type itself.
    /// </summary>
    [Fact]
    public void WebApi_does_not_reference_the_Cosmos_SDK()
    {
        var offenders = Disallowed(WebApi, IsNotCosmosSdk);

        Assert.True(
            offenders.Count == 0,
            $"{WebApi.GetName().Name} must leave Cosmos DB to Infrastructure, but references: {string.Join(", ", offenders)}");
    }

    /// <summary>
    /// The checker itself must be able to fail: Infrastructure does use the Cosmos SDK and Azure.Core,
    /// so judged by Domain's rule it has to be reported. Without this, a broken reference walk
    /// (an empty list) would pass every rule above.
    /// </summary>
    [Fact]
    public void The_check_reports_a_layer_that_breaks_the_rule()
    {
        var offenders = Disallowed(Infrastructure, IsBaseClassLibrary);

        Assert.Contains(CosmosSdk, offenders);
        Assert.Contains("Azure.Core", offenders);
        Assert.Contains("RecipeVault.Application", offenders);
    }

    /// <summary>
    /// The WebApi rule can fail too: judged by it, Infrastructure (which does use the SDK) is
    /// reported, by the SDK's name and nothing else.
    /// </summary>
    [Fact]
    public void The_Cosmos_rule_reports_an_assembly_that_uses_the_SDK()
    {
        Assert.Equal([CosmosSdk], Disallowed(Infrastructure, IsNotCosmosSdk));
    }

    private static void AssertOnlyAllowed(Assembly assembly, Func<string, bool> allowed, string allowedDescription)
    {
        var offenders = Disallowed(assembly, allowed);
        Assert.True(
            offenders.Count == 0,
            $"{assembly.GetName().Name} may reference only {allowedDescription}, but references: {string.Join(", ", offenders)}");
    }

    private static List<string> Disallowed(Assembly assembly, Func<string, bool> allowed) =>
        assembly.GetReferencedAssemblies()
            .Select(reference => reference.Name ?? string.Empty)
            .Where(name => !allowed(name))
            .Order(StringComparer.Ordinal)
            .ToList();

    private static bool IsBaseClassLibrary(string name) =>
        name is "System" or "netstandard" or "mscorlib" || name.StartsWith("System.", StringComparison.Ordinal);

    private static bool IsNotCosmosSdk(string name) => !string.Equals(name, CosmosSdk, StringComparison.Ordinal);
}

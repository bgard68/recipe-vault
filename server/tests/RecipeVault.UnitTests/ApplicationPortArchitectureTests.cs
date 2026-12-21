using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The web layer reaches the store only through the Application's use cases
/// (<see cref="RecipeService"/>, <see cref="IdempotentRecipeService"/>), never through a port the
/// Application declares for Infrastructure to implement: <see cref="IRecipeRepository"/>,
/// <see cref="IIdempotencyStore"/>, <see cref="ISampleRecipeSource"/>, and any interface added to
/// the Application later. The rules that make a write safe -- validation, the per-user cap,
/// optimistic concurrency, the Idempotency-Key protocol -- live in those services, and an endpoint
/// that took the repository would skip them.
/// <para>
/// Checked on WebApi's compiled metadata, as <see cref="LayerDependencyTests"/> checks assembly
/// references: every type an assembly uses from another one -- in a handler's parameters, a field,
/// a generic argument (<c>GetRequiredService&lt;T&gt;</c>), a <c>typeof</c> or a method body -- is
/// a TypeReference row, so no use can hide from it. A mention in a doc comment is not a use.
/// </para>
/// </summary>
public sealed class ApplicationPortArchitectureTests
{
    private static readonly Assembly Application = typeof(RecipeService).Assembly;
    private static readonly Assembly Infrastructure = typeof(DependencyInjection).Assembly;
    private static readonly Assembly WebApi = typeof(Program).Assembly;

    [Fact]
    public void WebApi_uses_no_Application_port_directly()
    {
        var offenders = PortsUsedBy(WebApi);

        Assert.True(
            offenders.Count == 0,
            $"{WebApi.GetName().Name} must go through the Application's services (RecipeService, " +
            $"IdempotentRecipeService), but uses these ports directly: {string.Join(", ", offenders)}");
    }

    /// <summary>
    /// The ports are found by reflection (every public interface in the Application), so one added
    /// later is covered without editing this test; the three known today must be among them.
    /// </summary>
    [Fact]
    public void The_ports_include_the_repository_the_key_store_and_the_sample_source()
    {
        var ports = Ports();

        Assert.Contains(typeof(IRecipeRepository).FullName!, ports);
        Assert.Contains(typeof(IIdempotencyStore).FullName!, ports);
        Assert.Contains(typeof(ISampleRecipeSource).FullName!, ports);
    }

    /// <summary>
    /// The check itself must be able to fail: Infrastructure implements the ports, so judged by
    /// the WebApi rule it has to be reported. Without this, a broken metadata walk (an empty
    /// list) would pass the rule above.
    /// </summary>
    [Fact]
    public void The_check_reports_an_assembly_that_uses_the_ports()
    {
        var used = PortsUsedBy(Infrastructure);

        Assert.Contains(typeof(IRecipeRepository).FullName!, used);
        Assert.Contains(typeof(IIdempotencyStore).FullName!, used);
        Assert.Contains(typeof(ISampleRecipeSource).FullName!, used);
    }

    private static List<string> PortsUsedBy(Assembly assembly) =>
        ReferencedTypeNames(assembly).Intersect(Ports(), StringComparer.Ordinal).Order(StringComparer.Ordinal).ToList();

    private static HashSet<string> Ports() =>
        Application.GetExportedTypes().Where(t => t.IsInterface).Select(t => t.FullName!).ToHashSet(StringComparer.Ordinal);

    /// <summary>The full name of every type the assembly's metadata references from other assemblies.</summary>
    private static HashSet<string> ReferencedTypeNames(Assembly assembly)
    {
        using var stream = File.OpenRead(assembly.Location);
        using var pe = new PEReader(stream);
        var metadata = pe.GetMetadataReader();
        return metadata.TypeReferences.Select(handle => FullName(metadata, handle)).ToHashSet(StringComparer.Ordinal);
    }

    private static string FullName(MetadataReader metadata, TypeReferenceHandle handle)
    {
        var reference = metadata.GetTypeReference(handle);
        var name = metadata.GetString(reference.Name);
        if (reference.ResolutionScope.Kind == HandleKind.TypeReference)
        {
            // A nested type: its scope is the enclosing type, named as reflection names it (Outer+Inner).
            return FullName(metadata, (TypeReferenceHandle)reference.ResolutionScope) + "+" + name;
        }

        var ns = metadata.GetString(reference.Namespace);
        return ns.Length == 0 ? name : ns + "." + name;
    }
}

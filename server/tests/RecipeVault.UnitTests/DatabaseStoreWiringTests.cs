using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Publishing;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Infrastructure;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// Every store comes from the database that is chosen: one left behind would keep a part of the
/// recipes somewhere else. Resolving connects to nothing, so no database is needed.
/// </summary>
public sealed class DatabaseStoreWiringTests
{
    private static readonly Type[] AllStores =
    [
        typeof(IRecipeRepository), typeof(IRecipePageReader), typeof(IRecipeEraser),
        typeof(IIdempotencyStore), typeof(IIdempotencyEraser), typeof(IRecipeShareStore), typeof(IRecipePhotoStore),
        typeof(IUserDocumentStore), typeof(IPublicationStore), typeof(IBuiltInLinkStore), typeof(IDeletedRecipeStore),
    ];

    public static TheoryData<Type> Stores { get; } = new(AllStores);

    private static ServiceProvider Build(string provider, bool hosted = false) =>
        new ServiceCollection()
            .AddSingleton<IConfiguration>(new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?>
                {
                    // Both are there, as on the live app after the move: only the provider decides.
                    ["Cosmos:Endpoint"] = "https://localhost:8081/",
                    ["Postgres:ConnectionString"] =
                        "Host=db.example;Database=d;Username=u;Password=made-up;SSL Mode=VerifyFull;Channel Binding=Require",
                    ["Database:Provider"] = provider,
                    ["WEBSITE_SITE_NAME"] = hosted ? "made-up-site" : null,
                })
                .Build())
            .AddSingleton(TimeProvider.System)
            .AddInfrastructure(Path.Combine(Path.GetTempPath(), $"rv-unused-{Guid.NewGuid():N}.json"))
            .BuildServiceProvider();

    private static string NamespaceOf(IServiceProvider services, Type store) => services.GetRequiredService(store).GetType().Namespace!;

    [Theory]
    [MemberData(nameof(Stores))]
    public void With_postgres_every_store_is_a_postgres_store(Type store)
    {
        using var services = Build("Postgres", hosted: true);

        Assert.Equal("RecipeVault.Infrastructure.Postgres", NamespaceOf(services, store));
    }

    [Theory]
    [MemberData(nameof(Stores))]
    public void With_cosmos_every_store_is_a_cosmos_store_although_a_postgres_connection_is_set(Type store)
    {
        using var services = Build("Cosmos", hosted: true);

        Assert.Equal("RecipeVault.Infrastructure.Cosmos", NamespaceOf(services, store));
    }

    [Fact]
    public void The_local_file_named_on_app_service_is_refused()
    {
        using var services = Build("LocalFile", hosted: true);

        var error = Assert.Throws<InvalidOperationException>(() => services.GetRequiredService<IRecipeRepository>());

        Assert.Equal(DependencyInjection.LocalStoreOnAppServiceMessage, error.Message);
    }

    /// <summary>A store added later without a line in <see cref="AllStores"/> would escape the two tests above.</summary>
    [Fact]
    public void The_list_of_stores_is_complete()
    {
        var registered = new ServiceCollection().AddInfrastructure("unused.json")
            .Select(service => service.ServiceType)
            .Where(type => type.IsInterface && type.Assembly == typeof(IRecipeRepository).Assembly && type != typeof(ISampleRecipeSource));

        Assert.Equal(
            registered.Select(type => type.Name).Order(StringComparer.Ordinal),
            AllStores.Select(type => type.Name).Order(StringComparer.Ordinal));
    }

    [Fact]
    public void The_name_told_to_the_web_app_is_the_one_it_knows() => Assert.Equal("postgres", StorageBackends.Postgres);
}

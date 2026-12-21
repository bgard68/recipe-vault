using System.Text;
using System.Text.Json;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// The size check before an all-or-nothing batch save (<see cref="RecipeBatchLimit"/>): an import
/// that fits in the 1 MiB request body can still serialize past Cosmos DB's 2 MB batch limit when
/// its text is non-ASCII (stored escaped as \uXXXX), and such a batch is refused whole, before
/// anything is written, by both stores.
/// </summary>
public sealed class RecipeBatchLimitTests : IDisposable
{
    private const string User = "u";
    private static readonly CancellationToken None = CancellationToken.None;
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-batch-" + Guid.NewGuid().ToString("N"));

    private string DataFile => Path.Combine(_directory, "recipes.json");

    public void Dispose()
    {
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    /// <summary>
    /// 100 recipes of 5,000 'é' of notes each: under 1 MiB as the request body (2 bytes of UTF-8 a
    /// character), about 3 MB once escaped (6 bytes a character) -- past Cosmos DB's 2 MB batch limit.
    /// </summary>
    internal static List<Recipe> NonAsciiImport(string userId) =>
        Enumerable.Range(1, 100)
            .Select(i => InMemoryRecipeRepository.Sample(userId, $"r-{i}") with { Notes = new string('é', 5000) })
            .ToList();

    [Fact]
    public void The_limit_leaves_headroom_under_the_two_megabyte_batch_limit()
    {
        Assert.Equal(1_800_000, RecipeBatchLimit.MaxBatchBytes);
        Assert.True(RecipeBatchLimit.MaxBatchBytes < 2 * 1024 * 1024);
    }

    [Fact]
    public void A_non_ascii_import_under_the_request_body_cap_is_over_the_batch_limit()
    {
        var recipes = NonAsciiImport(User);
        var asRequestBody = Encoding.UTF8.GetByteCount(JsonSerializer.Serialize(
            recipes.Select(r => new { title = r.Title, notes = r.Notes }),
            new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));

        Assert.True(asRequestBody < 1024 * 1024, $"request body {asRequestBody} bytes");
        Assert.True(RecipeBatchLimit.SerializedBytes(recipes) > 2 * 1024 * 1024);
        var refused = Assert.Throws<RecipeBatchTooLargeException>(() => RecipeBatchLimit.EnsureFits(recipes));
        Assert.Equal(RecipeBatchLimit.MaxBatchBytes, refused.Limit);
        Assert.DoesNotContain("é", refused.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void A_batch_at_the_limit_fits_and_one_byte_more_does_not()
    {
        var recipe = InMemoryRecipeRepository.Sample(User, "r-1");
        var baseSize = RecipeBatchLimit.SerializedBytes([recipe]);
        var atLimit = recipe with { Notes = new string('n', (int)(RecipeBatchLimit.MaxBatchBytes - baseSize)) };
        var overLimit = atLimit with { Notes = atLimit.Notes + "n" };

        Assert.Equal(RecipeBatchLimit.MaxBatchBytes, RecipeBatchLimit.SerializedBytes([atLimit]));
        RecipeBatchLimit.EnsureFits([atLimit]);
        Assert.Throws<RecipeBatchTooLargeException>(() => RecipeBatchLimit.EnsureFits([overLimit]));
    }

    [Fact]
    public async Task The_local_file_store_refuses_the_same_batch_and_writes_nothing()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        await store.UpsertAsync(InMemoryRecipeRepository.Sample(User, "existing"), None);
        var recipes = NonAsciiImport(User);

        await Assert.ThrowsAsync<RecipeBatchTooLargeException>(() => store.AddRangeAsync(User, recipes, None));
        await Assert.ThrowsAsync<RecipeBatchTooLargeException>(() => store.AddRangeIfAbsentAsync(User, recipes, None));
        await Assert.ThrowsAsync<RecipeBatchTooLargeException>(() => store.RestoreSamplesAsync(User, recipes, None));

        Assert.Equal(["existing"], (await store.ListVersionedByUserAsync(User, None)).Recipes().Select(r => r.Id));
    }

    [Fact]
    public async Task An_import_over_the_limit_through_the_service_is_refused_whole()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        var service = new RecipeService(store, new TestSampleRecipes(), TimeProvider.System);
        var inputs = NonAsciiImport(User).Select(r => (RecipeInput?)new RecipeInput(Title: r.Title, Notes: r.Notes)).ToList();

        await Assert.ThrowsAsync<RecipeBatchTooLargeException>(() => service.ImportAsync(User, inputs, None));

        Assert.Equal(0, await store.CountByUserAsync(User, None));
    }
}

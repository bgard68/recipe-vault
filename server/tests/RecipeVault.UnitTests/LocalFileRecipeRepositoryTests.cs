using System.Text.Json;
using RecipeVault.Application;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// Ported from api/test/store.test.js: the local-file store seeds only on first run and never
/// overwrites a data file it cannot read. Each test works in its own throwaway directory.
/// </summary>
public sealed class LocalFileRecipeRepositoryTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "recipe-vault-store-" + Guid.NewGuid().ToString("N"));

    private string DataFile => Path.Combine(_directory, ".data", "recipes.json");

    public void Dispose()
    {
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    [Fact]
    public async Task First_run_with_no_data_file_or_folder_seeds_it()
    {
        using var store = new LocalFileRecipeRepository(DataFile);

        var recipes = await store.ListByUserAsync(LocalDevUser.UserId, CancellationToken.None);

        Assert.Equal(4, recipes.Count);
        Assert.All(recipes, r => Assert.Equal(LocalDevUser.UserId, r.UserId));
        Assert.Equal("seed-cookies", recipes[0].Id); // newest updatedAt first
        Assert.True(File.Exists(DataFile));
    }

    [Fact]
    public async Task A_corrupt_data_file_is_an_error_and_is_left_untouched()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(DataFile)!);
        await File.WriteAllTextAsync(DataFile, "{ not json");
        using var store = new LocalFileRecipeRepository(DataFile);

        await Assert.ThrowsAnyAsync<JsonException>(() => store.ListByUserAsync(LocalDevUser.UserId, CancellationToken.None));
        Assert.Equal("{ not json", await File.ReadAllTextAsync(DataFile));
    }

    [Fact]
    public async Task A_data_file_that_is_not_an_array_is_an_error_and_is_left_untouched()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(DataFile)!);
        await File.WriteAllTextAsync(DataFile, "{}");
        using var store = new LocalFileRecipeRepository(DataFile);

        await Assert.ThrowsAsync<InvalidDataException>(
            () => store.UpsertAsync(InMemoryRecipeRepository.Sample("u", "r"), CancellationToken.None));
        Assert.Equal("{}", await File.ReadAllTextAsync(DataFile));
    }

    [Fact]
    public async Task Recipes_round_trip_per_user_and_survive_a_new_instance()
    {
        using (var store = new LocalFileRecipeRepository(DataFile))
        {
            await store.UpsertAsync(InMemoryRecipeRepository.Sample("alice", "r-1") with { ImageUrl = "https://example.com/i.png" }, CancellationToken.None);
            await store.UpsertAsync(InMemoryRecipeRepository.Sample("bob", "r-1", title: "Bob's"), CancellationToken.None);
            await store.UpsertAsync(InMemoryRecipeRepository.Sample("alice", "r-1", title: "Renamed"), CancellationToken.None);
        }

        using var reopened = new LocalFileRecipeRepository(DataFile);
        var alice = await reopened.GetByIdAsync("alice", "r-1", CancellationToken.None);
        Assert.Equal("Renamed", alice!.Title);
        Assert.Null(alice.ImageUrl);
        Assert.Equal("Bob's", (await reopened.GetByIdAsync("bob", "r-1", CancellationToken.None))!.Title);
        Assert.Null(await reopened.GetByIdAsync("alice", "missing", CancellationToken.None));

        Assert.True(await reopened.DeleteAsync("alice", "r-1", CancellationToken.None));
        Assert.False(await reopened.DeleteAsync("alice", "r-1", CancellationToken.None));
        Assert.NotNull(await reopened.GetByIdAsync("bob", "r-1", CancellationToken.None));
    }

    [Fact]
    public async Task The_file_is_camel_case_json_without_null_links()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        await store.ListByUserAsync("anyone", CancellationToken.None); // seeds
        await store.UpsertAsync(InMemoryRecipeRepository.Sample("u", "r-1"), CancellationToken.None);

        var text = await File.ReadAllTextAsync(DataFile);
        Assert.Contains("\"userId\": \"u\"", text);
        Assert.DoesNotContain("imageUrl", text);
        Assert.DoesNotContain("UserId", text);
    }

    [Fact]
    public async Task Concurrent_writes_are_all_kept()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        await Task.WhenAll(Enumerable.Range(0, 20)
            .Select(i => store.UpsertAsync(InMemoryRecipeRepository.Sample("u", $"r-{i}"), CancellationToken.None)));

        Assert.Equal(20, (await store.ListByUserAsync("u", CancellationToken.None)).Count);
    }
}

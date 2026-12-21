using System.Text.Json;
using RecipeVault.Application;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Infrastructure.Samples;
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

        var recipes = (await store.ListVersionedByUserAsync(LocalDevUser.UserId, CancellationToken.None)).Recipes();

        Assert.Equal(6, recipes.Count);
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

        await Assert.ThrowsAnyAsync<JsonException>(() => store.ListVersionedByUserAsync(LocalDevUser.UserId, CancellationToken.None));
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
        var alice = (await reopened.GetForUpdateAsync("alice", "r-1", CancellationToken.None))?.Recipe;
        Assert.Equal("Renamed", alice!.Title);
        Assert.Null(alice.ImageUrl);
        Assert.Equal("Bob's", (await reopened.GetForUpdateAsync("bob", "r-1", CancellationToken.None))!.Recipe.Title);
        Assert.Null(await reopened.GetForUpdateAsync("alice", "missing", CancellationToken.None));

        Assert.True(await reopened.DeleteAsync("alice", "r-1", CancellationToken.None));
        Assert.False(await reopened.DeleteAsync("alice", "r-1", CancellationToken.None));
        Assert.NotNull(await reopened.GetForUpdateAsync("bob", "r-1", CancellationToken.None));
    }

    [Fact]
    public async Task The_file_is_camel_case_json_without_null_links()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        await store.ListVersionedByUserAsync("anyone", CancellationToken.None); // seeds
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

        Assert.Equal(20, (await store.ListVersionedByUserAsync("u", CancellationToken.None)).Recipes().Count);
    }

    [Fact]
    public async Task A_batch_of_new_recipes_is_saved_and_survives_a_new_instance()
    {
        using (var store = new LocalFileRecipeRepository(DataFile))
        {
            var batch = Enumerable.Range(1, 3).Select(i => InMemoryRecipeRepository.Sample("u", $"r-{i}")).ToList();
            Assert.Equal(batch, (await store.AddRangeAsync("u", batch, CancellationToken.None)).Recipes());
        }

        using var reopened = new LocalFileRecipeRepository(DataFile);
        Assert.Equal(["r-1", "r-2", "r-3"], (await reopened.ListVersionedByUserAsync("u", CancellationToken.None)).Recipes().Select(r => r.Id).Order());
    }

    [Fact]
    public async Task A_batch_that_cannot_be_saved_whole_saves_nothing()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        await store.UpsertAsync(InMemoryRecipeRepository.Sample("u", "r-1"), CancellationToken.None);

        await Assert.ThrowsAsync<InvalidOperationException>(() => store.AddRangeAsync(
            "u",
            [InMemoryRecipeRepository.Sample("u", "r-2"), InMemoryRecipeRepository.Sample("u", "r-1", title: "Dup")],
            CancellationToken.None));

        var stored = Assert.Single((await store.ListVersionedByUserAsync("u", CancellationToken.None)).Recipes());
        Assert.Equal(("r-1", "Toast"), (stored.Id, stored.Title));
    }

    [Fact]
    public async Task A_replace_with_a_stale_version_is_a_conflict_and_changes_nothing()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        await store.UpsertAsync(InMemoryRecipeRepository.Sample("u", "r-1"), CancellationToken.None);
        var read = (await store.GetForUpdateAsync("u", "r-1", CancellationToken.None))!;
        await store.UpsertAsync(read.Recipe with { Title = "Changed meanwhile" }, CancellationToken.None);

        var stale = await store.ReplaceAsync(read.Recipe with { Title = "Mine" }, read.Version, CancellationToken.None);

        Assert.Equal(ReplaceStatus.Conflict, stale.Status);
        Assert.Equal("Changed meanwhile", (await store.GetForUpdateAsync("u", "r-1", CancellationToken.None))!.Recipe.Title);

        var fresh = (await store.GetForUpdateAsync("u", "r-1", CancellationToken.None))!;
        Assert.NotEqual(read.Version, fresh.Version);
        var replaced = await store.ReplaceAsync(fresh.Recipe with { Title = "Mine" }, fresh.Version, CancellationToken.None);
        Assert.Equal(ReplaceStatus.Replaced, replaced.Status);
        Assert.Equal("Mine", (await store.GetForUpdateAsync("u", "r-1", CancellationToken.None))!.Recipe.Title);
    }

    [Fact]
    public async Task Upsert_and_replace_return_the_version_a_read_then_sees_as_a_strong_entity_tag()
    {
        using var store = new LocalFileRecipeRepository(DataFile);

        var saved = await store.UpsertAsync(InMemoryRecipeRepository.Sample("u", "r-1"), CancellationToken.None);
        Assert.Matches("^\"[0-9A-F]{64}\"$", saved.Version);
        Assert.Equal(saved.Version, (await store.GetForUpdateAsync("u", "r-1", CancellationToken.None))!.Version);

        var replaced = await store.ReplaceAsync(saved.Recipe with { Title = "Mine" }, saved.Version, CancellationToken.None);
        Assert.NotEqual(saved.Version, replaced.Version);
        Assert.Equal(replaced.Version, (await store.GetForUpdateAsync("u", "r-1", CancellationToken.None))!.Version);
    }

    [Fact]
    public async Task A_conditional_delete_with_a_stale_version_is_a_conflict_and_deletes_nothing()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        var first = await store.UpsertAsync(InMemoryRecipeRepository.Sample("u", "r-1"), CancellationToken.None);
        var second = await store.UpsertAsync(first.Recipe with { Title = "Changed meanwhile" }, CancellationToken.None);

        Assert.Equal(DeleteStatus.Conflict, await store.DeleteIfMatchAsync("u", "r-1", first.Version, CancellationToken.None));
        Assert.Equal("Changed meanwhile", (await store.GetForUpdateAsync("u", "r-1", CancellationToken.None))!.Recipe.Title);

        Assert.Equal(DeleteStatus.NotFound, await store.DeleteIfMatchAsync("other", "r-1", second.Version, CancellationToken.None));
        Assert.Equal(DeleteStatus.Deleted, await store.DeleteIfMatchAsync("u", "r-1", second.Version, CancellationToken.None));
        Assert.Null(await store.GetForUpdateAsync("u", "r-1", CancellationToken.None));
        Assert.Equal(DeleteStatus.NotFound, await store.DeleteIfMatchAsync("u", "r-1", second.Version, CancellationToken.None));
    }

    [Fact]
    public async Task A_replace_of_a_deleted_recipe_is_not_found_and_does_not_recreate_it()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        await store.UpsertAsync(InMemoryRecipeRepository.Sample("u", "r-1"), CancellationToken.None);
        var read = (await store.GetForUpdateAsync("u", "r-1", CancellationToken.None))!;
        await store.DeleteAsync("u", "r-1", CancellationToken.None);

        var outcome = await store.ReplaceAsync(read.Recipe with { Title = "Mine" }, read.Version, CancellationToken.None);

        Assert.Equal(ReplaceStatus.NotFound, outcome.Status);
        Assert.Null(await store.GetForUpdateAsync("u", "r-1", CancellationToken.None));
    }

    [Fact]
    public async Task The_samples_marker_is_kept_in_a_sidecar_and_survives_a_new_instance()
    {
        var samples = new SampleRecipeCatalog().ForUser("u");
        using (var store = new LocalFileRecipeRepository(DataFile))
        {
            Assert.True(await store.SeedSamplesOnceAsync("u", samples, CancellationToken.None));
            Assert.False(await store.SeedSamplesOnceAsync("u", samples, CancellationToken.None));
            await store.DeleteAsync("u", "seed-cookies", CancellationToken.None);
        }

        using var reopened = new LocalFileRecipeRepository(DataFile);
        Assert.False(await reopened.SeedSamplesOnceAsync("u", samples, CancellationToken.None));
        Assert.Equal(5, (await reopened.ListVersionedByUserAsync("u", CancellationToken.None)).Recipes().Count);
        Assert.True(await reopened.SeedSamplesOnceAsync("other", new SampleRecipeCatalog().ForUser("other"), CancellationToken.None));

        Assert.Equal<string>(["other", "u"], JsonSerializer.Deserialize<string[]>(await File.ReadAllTextAsync(DataFile + ".samples.json"))!);
        var text = await File.ReadAllTextAsync(DataFile);
        Assert.DoesNotContain("samples-marker", text);
    }

    [Fact]
    public async Task A_store_seeded_by_the_old_first_run_keeps_its_recipes_when_samples_are_seeded()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        var firstRun = (await store.ListVersionedByUserAsync(LocalDevUser.UserId, CancellationToken.None)).Recipes(); // old-style seed, no marker
        var edited = firstRun.Single(r => r.Id == "seed-shakshuka") with { Title = "Edited before the marker existed" };
        await store.UpsertAsync(edited, CancellationToken.None);
        Assert.False(File.Exists(DataFile + ".samples.json"));

        var stamped = new SampleRecipeCatalog().ForUser(LocalDevUser.UserId)
            .Select(r => r with { CreatedAt = "2030-01-01T00:00:00.000Z", UpdatedAt = "2030-01-01T00:00:00.000Z" })
            .ToList();
        Assert.True(await store.SeedSamplesOnceAsync(LocalDevUser.UserId, stamped, CancellationToken.None));

        var after = (await store.ListVersionedByUserAsync(LocalDevUser.UserId, CancellationToken.None)).Recipes();
        Assert.Equal(6, after.Count);
        // Compared as JSON: a recipe read back from the file has new list instances.
        static string Json(IEnumerable<Domain.Recipes.Recipe> recipes) =>
            JsonSerializer.Serialize(recipes.OrderBy(r => r.Id, StringComparer.Ordinal));
        Assert.Equal(Json([edited]), Json(after.Where(r => r.Id == "seed-shakshuka")));
        Assert.Equal(Json(firstRun.Where(r => r.Id != "seed-shakshuka")), Json(after.Where(r => r.Id != "seed-shakshuka")));
    }

    [Fact]
    public async Task Restore_upserts_the_samples_and_records_the_marker()
    {
        using var store = new LocalFileRecipeRepository(DataFile);
        await store.UpsertAsync(InMemoryRecipeRepository.Sample("u", "seed-cookies", "Edited"), CancellationToken.None);
        await store.UpsertAsync(InMemoryRecipeRepository.Sample("u", "mine", "Mine"), CancellationToken.None);

        await store.RestoreSamplesAsync("u", new SampleRecipeCatalog().ForUser("u"), CancellationToken.None);

        var recipes = (await store.ListVersionedByUserAsync("u", CancellationToken.None)).Recipes();
        Assert.Equal(7, recipes.Count);
        Assert.NotEqual("Edited", recipes.Single(r => r.Id == "seed-cookies").Title);
        Assert.Equal("Mine", recipes.Single(r => r.Id == "mine").Title);
        Assert.False(await store.SeedSamplesOnceAsync("u", new SampleRecipeCatalog().ForUser("u"), CancellationToken.None));
    }

    [Fact]
    public async Task A_corrupt_samples_marker_file_is_an_error_and_is_left_untouched()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(DataFile)!);
        await File.WriteAllTextAsync(DataFile + ".samples.json", "{ not json");
        using var store = new LocalFileRecipeRepository(DataFile);

        await Assert.ThrowsAnyAsync<JsonException>(
            () => store.SeedSamplesOnceAsync("u", new SampleRecipeCatalog().ForUser("u"), CancellationToken.None));
        Assert.Equal("{ not json", await File.ReadAllTextAsync(DataFile + ".samples.json"));
    }
}

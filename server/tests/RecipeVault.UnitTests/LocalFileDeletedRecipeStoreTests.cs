using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Infrastructure.Cosmos;
using RecipeVault.Infrastructure.LocalFile;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>The local-file store against <see cref="DeletedRecipeStoreContract"/>, and what is its own.</summary>
public sealed class LocalFileDeletedRecipeStoreTests : DeletedRecipeStoreContract, IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-deleted-" + Guid.NewGuid().ToString("N"));
    private readonly LocalFileRecipeRepository _recipes;
    private readonly LocalFileRecipePhotoStore _photos;
    private readonly LocalFileDeletedRecipeStore _store;

    public LocalFileDeletedRecipeStoreTests()
    {
        _recipes = new LocalFileRecipeRepository(RecipeFilePath);
        _photos = new LocalFileRecipePhotoStore(RecipeFilePath, _recipes);
        _store = new LocalFileDeletedRecipeStore(RecipeFilePath, _recipes, _photos, TimeProvider.System);
    }

    protected override IDeletedRecipeStore Deleted => _store;

    protected override IRecipeRepository Recipes => _recipes;

    protected override IRecipePhotoStore Photos => _photos;

    private string RecipeFilePath => Path.Combine(_directory, "recipes.json");

    public void Dispose()
    {
        _store.Dispose();
        _photos.Dispose();
        _recipes.Dispose();
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    [Fact]
    public async Task What_is_kept_survives_a_restart_and_the_recipe_is_out_of_the_recipe_file()
    {
        await _recipes.UpsertAsync(InMemoryRecipeRepository.Sample("u", "r-1", "Unusual title"), None);
        var id = (await _store.MoveAsync("u", "r-1", null, DateTimeOffset.UtcNow, None)).DeletedId!;

        using var restarted = new LocalFileDeletedRecipeStore(RecipeFilePath, _recipes, _photos, TimeProvider.System);

        Assert.Equal("Unusual title", (await restarted.FindAsync("u", id, None))!.Content!.Recipe.Title);
        Assert.DoesNotContain("Unusual title", await File.ReadAllTextAsync(RecipeFilePath), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("null")]
    [InlineData("[{\"userId\":")]
    public async Task A_file_that_cannot_be_read_stops_a_delete_before_the_recipe_goes(string content)
    {
        await _recipes.UpsertAsync(InMemoryRecipeRepository.Sample("u", "r-1"), None);
        await File.WriteAllTextAsync(_store.FilePath, content);

        await Assert.ThrowsAnyAsync<Exception>(() => _store.MoveAsync("u", "r-1", null, DateTimeOffset.UtcNow, None));

        Assert.NotNull(await _recipes.GetForUpdateAsync("u", "r-1", None));
        Assert.Equal(content, await File.ReadAllTextAsync(_store.FilePath));
    }

    /// <summary>The largest size the recipe store adds back: a larger one could be kept and never restored.</summary>
    [Fact]
    public async Task A_recipe_too_large_to_restore_is_not_deleted()
    {
        await _recipes.UpsertAsync(
            InMemoryRecipeRepository.Sample("u", "r-1") with { Notes = new string('n', RecipeBatchLimit.MaxBatchBytes) }, None);

        await Assert.ThrowsAsync<DeletedRecipeTooLargeException>(
            () => _store.MoveAsync("u", "r-1", null, DateTimeOffset.UtcNow, None));

        Assert.NotNull(await _recipes.GetForUpdateAsync("u", "r-1", None));
        Assert.Empty(await _store.ListAsync("u", None));
    }

    [Theory]
    [InlineData("https://localhost:8081", typeof(CosmosDeletedRecipeStore))]
    [InlineData("", typeof(LocalFileDeletedRecipeStore))]
    public void The_app_keeps_deleted_recipes_where_the_recipes_are(string endpoint, Type expected)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["Cosmos:Endpoint"] = endpoint })
            .Build();
        using var services = new ServiceCollection()
            .AddSingleton<IConfiguration>(configuration)
            .AddSingleton(TimeProvider.System)
            .AddInfrastructure(Path.Combine(_directory, "unused.json"))
            .BuildServiceProvider();

        Assert.IsType(expected, services.GetRequiredService<IDeletedRecipeStore>());
    }

    /// <summary>
    /// No recipe operation reaches a deleted recipe's document. The repository has no container here, so any
    /// attempt to reach the store would throw.
    /// </summary>
    [Theory]
    [InlineData("")]
    [InlineData("-body")]
    [InlineData("-photo")]
    public async Task No_recipe_operation_in_Cosmos_reaches_a_deleted_recipe(string suffix)
    {
        var repository = new CosmosRecipeRepository(null!, TimeProvider.System);
        var id = "deleted-" + new string('0', 64) + suffix;

        Assert.Null(await repository.GetForUpdateAsync("u", id, None));
        Assert.Empty(await repository.GetManyAsync("u", [id], None));
        Assert.False(await repository.DeleteAsync("u", id, None));
        await Assert.ThrowsAsync<ArgumentException>(() => repository.UpsertAsync(InMemoryRecipeRepository.Sample("u", id), None));
    }
}

/// <summary>
/// The local-file store when the app stops between two of its writes. The recipes and pictures are in
/// memory, where a call can be made to fail; the file is real.
/// </summary>
public sealed class LocalFileDeletedRecipeStoreStopTests : IDisposable
{
    private const string Me = "u";
    private const string Id = "r-1";
    private static readonly CancellationToken None = CancellationToken.None;

    private readonly string _directory = Path.Combine(Path.GetTempPath(), "rv-deleted-stop-" + Guid.NewGuid().ToString("N"));
    private readonly InMemoryRecipeRepository _recipes = new();
    private readonly InMemoryRecipePhotoStore _photos;
    private readonly FakeTimeProvider _clock = new(new DateTimeOffset(2026, 12, 31, 10, 0, 0, TimeSpan.Zero));
    private readonly LocalFileDeletedRecipeStore _store;

    public LocalFileDeletedRecipeStoreStopTests()
    {
        _photos = new InMemoryRecipePhotoStore(_recipes);
        _store = new LocalFileDeletedRecipeStore(Path.Combine(_directory, "recipes.json"), _recipes, _photos, _clock);
    }

    public void Dispose()
    {
        _store.Dispose();
        if (Directory.Exists(_directory))
        {
            Directory.Delete(_directory, recursive: true);
        }
    }

    private sealed class StopException : Exception;

    private async Task AddAsync(int photo = 1)
    {
        var saved = await _recipes.UpsertAsync(InMemoryRecipeRepository.Sample(Me, Id), None);
        var picture = TestJpeg.Photo(photo);
        await _photos.TrySaveAsync(saved.Recipe with { Photo = picture.Hash }, saved.Version, picture, None);
    }

    private async Task<string> MoveAsync() => (await _store.MoveAsync(Me, Id, null, _clock.GetUtcNow(), None)).DeletedId!;

    private async Task<DeletedRecipeFound> FindAsync(string id) => (await _store.FindAsync(Me, id, None))!;

    private async Task AssertRestoredOnceAsync(string id, string asId = Id)
    {
        Assert.Equal(new RestoredRecipe(asId, asId != Id), (await FindAsync(id)).RestoredAs);
        Assert.Equal(asId, Assert.Single(_recipes.All).Id);
        Assert.Equal(TestJpeg.Photo(1).Hash, (await _photos.GetAsync(Me, asId, None))?.Hash);
        Assert.Empty(await _store.ListAsync(Me, None));
        Assert.DoesNotContain("Toast", await File.ReadAllTextAsync(_store.FilePath), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_delete_that_stops_after_its_entry_leaves_the_recipe_and_the_entry()
    {
        await AddAsync();
        _recipes.BeforeDelete = (_, _) => throw new StopException();

        await Assert.ThrowsAsync<StopException>(MoveAsync);

        Assert.Single(_recipes.All);
        Assert.NotNull(await _photos.GetAsync(Me, Id, None));
        Assert.Single(await _store.ListAsync(Me, None));
    }

    [Fact]
    public async Task A_delete_that_stops_after_the_recipe_has_kept_it_with_its_picture()
    {
        await AddAsync();
        _recipes.BeforeDelete = (_, _) => _photos.Before = _ => throw new StopException();

        await Assert.ThrowsAsync<StopException>(MoveAsync);

        _photos.Before = null;
        Assert.Empty(_recipes.All);
        var kept = Assert.Single(await _store.ListAsync(Me, None));
        Assert.True((await FindAsync(kept.Id)).Content!.HasPhoto);
    }

    [Fact]
    public async Task A_recipe_edited_before_the_delete_is_read_again_and_kept_once()
    {
        await AddAsync();
        _recipes.BeforeDelete = (_, _) =>
        {
            _recipes.BeforeDelete = null;
            _recipes.Add(_recipes.All.Single() with { Title = "Edited" });
        };

        await MoveAsync();

        Assert.Empty(_recipes.All);
        Assert.Equal("Edited", Assert.Single(await _store.ListAsync(Me, None)).Title);
    }

    [Fact]
    public async Task A_recipe_that_changes_every_time_is_kept_and_no_entry_is_left()
    {
        await AddAsync();
        var edits = 0;
        _recipes.BeforeDelete = (_, _) => _recipes.Add(_recipes.All.Single() with { Title = $"Edit {++edits}" });

        var error = await Assert.ThrowsAsync<RecipeStoreException>(MoveAsync);

        Assert.Equal((RecipeStoreFailureKind.Unavailable, 3), (error.Kind, edits));
        Assert.Single(_recipes.All);
        Assert.Empty(await _store.ListAsync(Me, None));
    }

    [Fact]
    public async Task A_recipe_that_goes_before_the_delete_leaves_no_entry()
    {
        await AddAsync();
        _recipes.BeforeDelete = (user, id) => _recipes.Remove(user, id);

        Assert.Equal(new MoveOutcome(MoveStatus.NotFound), await _store.MoveAsync(Me, Id, null, _clock.GetUtcNow(), None));

        Assert.Empty(await _store.ListAsync(Me, None));
    }

    /// <summary>Nothing came back yet, so it is found as before and can be restored, also under another id.</summary>
    [Theory]
    [InlineData(Id)]
    [InlineData("r-2")]
    public async Task A_restore_that_stops_before_the_recipe_can_be_done_again(string asId)
    {
        await AddAsync();
        var id = await MoveAsync();
        _recipes.FailAddRangeIfAbsentWith = new StopException();
        var found = await FindAsync(id);
        await Assert.ThrowsAsync<StopException>(() => _store.TryRestoreAsync(Me, id, found, Id, None));
        _recipes.FailAddRangeIfAbsentWith = null;

        var again = await FindAsync(id);
        Assert.NotNull(again.Content);
        Assert.Equal(RestoreStatus.Restored, (await _store.TryRestoreAsync(Me, id, again, asId, None)).Status);

        await AssertRestoredOnceAsync(id, asId);
    }

    [Theory]
    [InlineData(Id)]
    [InlineData("r-2")]
    public async Task A_restore_that_stops_after_the_recipe_is_finished_by_the_next_look(string asId)
    {
        await AddAsync();
        var id = await MoveAsync();
        var found = await FindAsync(id);
        _photos.Before = _ => throw new StopException();
        await Assert.ThrowsAsync<StopException>(() => _store.TryRestoreAsync(Me, id, found, asId, None));
        _photos.Before = null;
        Assert.Single(_recipes.All);

        await AssertRestoredOnceAsync(id, asId);
    }

    [Fact]
    public async Task A_restore_that_stops_after_the_picture_is_finished_by_the_next_look()
    {
        await AddAsync();
        var id = await MoveAsync();
        var found = await FindAsync(id);
        FileStream? held = null;
        _photos.Before = _ =>
        {
            // The temporary file of the store's last write cannot be opened while this holds it.
            held ??= new FileStream(_store.FilePath + ".tmp", FileMode.Create, FileAccess.Write, FileShare.None);
            return Task.CompletedTask;
        };
        await Assert.ThrowsAnyAsync<IOException>(() => _store.TryRestoreAsync(Me, id, found, Id, None));
        _photos.Before = null;
        Assert.NotNull(held);
        await held.DisposeAsync();
        Assert.NotNull(await _photos.GetAsync(Me, Id, None));

        await AssertRestoredOnceAsync(id);
    }

    /// <summary>The restore stopped before it added the recipe, and then another one took that id.</summary>
    [Fact]
    public async Task Another_recipe_under_the_old_id_is_not_taken_for_the_restored_one()
    {
        await AddAsync();
        var id = await MoveAsync();
        _recipes.FailAddRangeIfAbsentWith = new StopException();
        var found = await FindAsync(id);
        await Assert.ThrowsAsync<StopException>(() => _store.TryRestoreAsync(Me, id, found, Id, None));
        _recipes.FailAddRangeIfAbsentWith = null;
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, Id, "Another") with { CreatedAt = "2026-06-01T00:00:00.000Z" });

        var again = await FindAsync(id);

        Assert.NotNull(again.Content);
        Assert.Equal(RestoreStatus.IdTaken, (await _store.TryRestoreAsync(Me, id, again, Id, None)).Status);
        Assert.Equal("Another", Assert.Single(_recipes.All).Title);
    }

    [Fact]
    public async Task The_next_delete_drops_a_marker_of_more_than_a_day_and_no_younger_one()
    {
        await AddAsync();
        var old = await MoveAsync();
        await _store.TryRestoreAsync(Me, old, await FindAsync(old), Id, None);
        _clock.Advance(TimeSpan.FromHours(23));
        var young = await MoveAsync();
        Assert.NotNull((await FindAsync(old)).RestoredAs);
        await _store.TryRestoreAsync(Me, young, await FindAsync(young), Id, None);
        _clock.Advance(TimeSpan.FromHours(2));

        await MoveAsync();

        Assert.Null(await _store.FindAsync(Me, old, None));
        Assert.NotNull((await FindAsync(young)).RestoredAs);
    }

    [Fact]
    public async Task The_file_holds_an_array_with_the_recipe_and_its_picture()
    {
        await AddAsync();
        var id = await MoveAsync();

        using var file = JsonDocument.Parse(await File.ReadAllTextAsync(_store.FilePath));

        var entry = Assert.Single(file.RootElement.EnumerateArray());
        Assert.Equal((id, Me), (entry.GetProperty("id").GetString(), entry.GetProperty("userId").GetString()));
        Assert.Equal("Toast", entry.GetProperty("recipe").GetProperty("title").GetString());
        Assert.Equal(TestJpeg.Photo(1).Bytes.ToArray(), entry.GetProperty("photo").GetBytesFromBase64());
    }
}

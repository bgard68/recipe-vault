using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Recipes;
using RecipeVault.Domain.Recipes;
using RecipeVault.Infrastructure;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// Updates and deletes conditional on the caller's version (HTTP If-Match): one conditional write,
/// never a retry, and a refusal that names the current version. Unconditional writes report the
/// new version too.
/// </summary>
public sealed class RecipeServiceConditionalTests
{
    private const string StaleVersion = "\"stale\"";
    private readonly InMemoryRecipeRepository _repository = new();
    private readonly RecipeService _service;

    public RecipeServiceConditionalTests() =>
        _service = new RecipeService(_repository, new TestSampleRecipes(), new FakeTimeProvider(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero)));

    private string Seed()
    {
        var recipe = InMemoryRecipeRepository.Sample("u", "r-1");
        _repository.Add(recipe);
        return RecipeContentVersion.Of(recipe);
    }

    private Recipe Stored => _repository.All.Single();

    [Fact]
    public async Task Create_and_update_report_the_stored_version()
    {
        var created = await _service.CreateAsync("u", new RecipeInput(Title: "Soup"), CancellationToken.None);
        Assert.Equal(RecipeContentVersion.Of(Stored), created.Version);

        var updated = await _service.UpdateAsync("u", Stored.Id, new RecipeInput(Title: "Stew"), CancellationToken.None);
        Assert.Equal(RecipeContentVersion.Of(Stored), updated.Version);
        Assert.NotEqual(created.Version, updated.Version);
    }

    [Fact]
    public async Task Get_versioned_returns_the_recipe_and_its_version()
    {
        var version = Seed();

        var found = await _service.GetVersionedAsync("u", "r-1", CancellationToken.None);

        Assert.Equal(new VersionedRecipe(Stored, version), found);
        Assert.Null(await _service.GetVersionedAsync("someone-else", "r-1", CancellationToken.None));
    }

    [Fact]
    public async Task A_matching_version_updates_once()
    {
        var version = Seed();

        var result = await _service.UpdateIfMatchAsync("u", "r-1", new RecipeInput(Title: "Renamed"), version, CancellationToken.None);

        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        Assert.Equal("Renamed", Stored.Title);
        Assert.Equal(RecipeContentVersion.Of(Stored), result.Version);
        Assert.Equal(1, _repository.ReplaceCount);
    }

    [Fact]
    public async Task A_stale_version_is_refused_with_the_current_version_and_writes_nothing()
    {
        var current = Seed();

        var result = await _service.UpdateIfMatchAsync("u", "r-1", new RecipeInput(Title: "Mine"), StaleVersion, CancellationToken.None);

        Assert.Equal(RecipeResultStatus.PreconditionFailed, result.Status);
        Assert.Equal(current, result.Version);
        Assert.Equal(RecipeService.PreconditionFailedMessage, result.Error);
        Assert.Equal("Toast", Stored.Title);
        Assert.Equal(0, _repository.ReplaceCount);
    }

    [Fact]
    public async Task A_concurrent_change_after_the_check_is_refused_not_retried()
    {
        var version = Seed();
        _repository.BeforeReplace = r => _repository.Add(r with { Title = "Theirs", UpdatedAt = "2030-01-01T00:00:00.000Z" });

        var result = await _service.UpdateIfMatchAsync("u", "r-1", new RecipeInput(Title: "Mine"), version, CancellationToken.None);

        Assert.Equal(RecipeResultStatus.PreconditionFailed, result.Status);
        Assert.Equal(1, _repository.ReplaceCount);
        Assert.Equal("Theirs", Stored.Title);
        Assert.Equal(RecipeContentVersion.Of(Stored), result.Version);
    }

    [Fact]
    public async Task A_recipe_deleted_after_the_check_is_not_found_and_not_recreated()
    {
        var version = Seed();
        _repository.BeforeReplace = r => _repository.Remove(r.UserId, r.Id);

        var result = await _service.UpdateIfMatchAsync("u", "r-1", new RecipeInput(Title: "Mine"), version, CancellationToken.None);

        Assert.Equal(RecipeResultStatus.NotFound, result.Status);
        Assert.Empty(_repository.All);
    }

    [Fact]
    public async Task A_conditional_update_of_another_users_recipe_is_not_found()
    {
        var version = Seed();

        var result = await _service.UpdateIfMatchAsync("intruder", "r-1", new RecipeInput(Title: "Mine"), version, CancellationToken.None);

        Assert.Equal(RecipeResultStatus.NotFound, result.Status);
        Assert.Equal("Toast", Stored.Title);
    }

    [Fact]
    public async Task A_conditional_delete_with_the_current_version_deletes()
    {
        var version = Seed();

        var result = await _service.DeleteIfMatchAsync("u", "r-1", version, CancellationToken.None);

        Assert.Equal(RecipeResultStatus.Ok, result.Status);
        Assert.Empty(_repository.All);
    }

    [Fact]
    public async Task A_conditional_delete_with_a_stale_version_keeps_the_recipe_and_names_the_current_version()
    {
        var current = Seed();

        var result = await _service.DeleteIfMatchAsync("u", "r-1", StaleVersion, CancellationToken.None);

        Assert.Equal(RecipeResultStatus.PreconditionFailed, result.Status);
        Assert.Equal(current, result.Version);
        Assert.Single(_repository.All);
        Assert.Equal(0, _repository.DeleteIfMatchCount);
    }

    [Fact]
    public async Task A_conditional_delete_of_a_missing_recipe_is_not_found()
    {
        var result = await _service.DeleteIfMatchAsync("u", "missing", StaleVersion, CancellationToken.None);

        Assert.Equal(RecipeResultStatus.NotFound, result.Status);
    }
}

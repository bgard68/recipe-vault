using Microsoft.Extensions.Time.Testing;
using RecipeVault.Application.Account;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Domain.Recipes;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>The sharing services over in-memory stores that hold one recipe.</summary>
public abstract class SharingTestBase
{
    private protected const string Me = "user-1";
    private protected const string Id = "r-1";
    private protected static readonly CancellationToken None = CancellationToken.None;

    private protected readonly InMemoryRecipeRepository _recipes = new();
    private protected readonly InMemoryRecipeShareStore _shares = new();
    private protected readonly TestSampleRecipes _samples = new();
    private protected readonly FakeTimeProvider _clock = new(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero));
    private protected readonly RecipeService _service;
    private protected readonly RecipeSharingService _sharing;
    private protected readonly SharedRecipeReader _reader;
    private protected readonly RecipeDeletionService _deletion;
    private protected readonly SampleRestoreService _restore;
    private protected readonly UserDataService _userData;

    protected SharingTestBase()
    {
        _service = new RecipeService(_recipes, _samples, _clock);
        _sharing = new RecipeSharingService(_recipes, _shares);
        _reader = new SharedRecipeReader(_recipes, _shares);
        _deletion = new RecipeDeletionService(_service, _sharing);
        _restore = new SampleRestoreService(_service, _sharing);
        _userData = new UserDataService(_recipes, new InMemoryIdempotencyStore(), new InMemoryUserDocumentStore(), _sharing);
        _recipes.Add(InMemoryRecipeRepository.Sample(Me, Id));
    }

    private protected async Task<string> TurnOn(string id = Id)
    {
        var result = await _sharing.TurnOnAsync(Me, id, None);
        Assert.Equal(ShareLinkStatus.Created, result.Status);
        return result.Token!;
    }

    /// <summary>Gives the user the samples seed-1 and seed-2.</summary>
    private protected async Task AddSamples()
    {
        _samples.Originals =
        [
            InMemoryRecipeRepository.Sample("template", "seed-1", "Sample 1"),
            InMemoryRecipeRepository.Sample("template", "seed-2", "Sample 2"),
        ];
        await _service.ListAsync(Me, RecipeQuery.None, None);
    }

    /// <summary>Resets the samples a second later, so that they get a new creation time.</summary>
    private protected Task<RecipeResult<IReadOnlyList<Recipe>>> Reset(CancellationToken cancellationToken = default)
    {
        _clock.Advance(TimeSpan.FromSeconds(1));
        return _restore.RestoreAsync(Me, SampleRestoreMode.Reset, cancellationToken);
    }

    private protected async Task<bool> Works(string token) => await _reader.ReadAsync(token, None) is not null;

    /// <summary>The rule RecipeSharingService keeps: nothing permanent that the owner's record does not name.</summary>
    private protected void AssertNoLostLookup() =>
        Assert.All(
            _shares.Lookups.Where(l => !l.Pending),
            l => Assert.Contains(_shares.Shares, s => s.TokenHash == l.Lookup.TokenHash));

    private protected void AssertNothingLeft()
    {
        Assert.Empty(_shares.Shares);
        Assert.Empty(_shares.Lookups);
    }

    /// <summary>Runs the operation with its nth store call failing, before or after the store has written.</summary>
    private protected async Task<bool> FailsAt(int call, bool afterWriting, Func<Task> operation)
    {
        _shares.ResetCalls();
        Task Fail(int number) => number == call ? Task.FromException(new IOException("Simulated.")) : Task.CompletedTask;
        if (afterWriting)
        {
            _shares.After = Fail;
        }
        else
        {
            _shares.Before = Fail;
        }

        try
        {
            await operation();
            return false;
        }
        catch (IOException)
        {
            // The failure simulated above; the caller checks what it left behind.
            return true;
        }
        finally
        {
            _shares.Before = null;
            _shares.After = null;
        }
    }
}

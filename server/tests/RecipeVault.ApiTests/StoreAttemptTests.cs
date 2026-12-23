using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using RecipeVault.Application.Recipes;
using RecipeVault.Tests;
using RecipeVault.WebApi.Hosting;
using Xunit;

namespace RecipeVault.ApiTests;

/// <summary>
/// A store error that arrives while the app shuts down ends the attempt as the cancellation it is
/// part of; at any other time it is the attempt's answer. Every test forces its moment.
/// </summary>
public sealed class StoreAttemptTests
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);
    private static readonly HttpRequestException Refused = new("refused");

    private static Task<Exception?> Attempt(Func<CancellationToken, Task> onRead, TimeSpan timeout, CancellationToken stopping) =>
        StoreAttempt.TryAsync(new StoreProbe(new InMemoryRecipeRepository { BeforeCount = onRead }), timeout, stopping);

    [Fact]
    public async Task An_error_during_a_shutdown_ends_as_the_cancellation_and_keeps_the_error()
    {
        using var stopping = new CancellationTokenSource();

        var ended = await Assert.ThrowsAsync<OperationCanceledException>(() => Attempt(
            _ =>
            {
                stopping.Cancel();
                throw Refused;
            },
            Patience,
            stopping.Token));

        Assert.Equal(stopping.Token, ended.CancellationToken);
        Assert.Same(Refused, ended.InnerException);
    }

    [Fact]
    public async Task An_error_without_a_shutdown_is_the_answer()
    {
        using var stopping = new CancellationTokenSource();

        Assert.Same(Refused, await Attempt(_ => throw Refused, Patience, stopping.Token));
    }

    /// <summary>The attempt's own time limit cancels the read too, but it is not a shutdown.</summary>
    [Fact]
    public async Task An_error_after_the_attempts_own_time_limit_is_the_answer()
    {
        using var stopping = new CancellationTokenSource();

        var error = await Attempt(
            token =>
            {
                Assert.True(token.WaitHandle.WaitOne(Patience));
                throw Refused;
            },
            TimeSpan.FromMilliseconds(20),
            stopping.Token);

        Assert.Same(Refused, error);
    }

    [Fact]
    public async Task Stopping_the_api_does_not_throw_when_the_store_fails_at_that_moment()
    {
        var reading = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var api = TestApi.LocalDevWith(services =>
        {
            services.RemoveAll<IRecipeRepository>();
            services.AddSingleton<IRecipeRepository>(new InMemoryRecipeRepository
            {
                // Holds its thread until the shutdown, so that the error always comes after it.
                BeforeCount = token =>
                {
                    reading.TrySetResult();
                    token.WaitHandle.WaitOne(Patience);
                    throw Refused;
                },
            });
            services.RemoveAll<StoreCheckSchedule>();
            services.AddSingleton(new StoreCheckSchedule(TimeSpan.FromMinutes(5), [], TimeSpan.FromHours(1)));
        });
        var check = Assert.Single(api.Services.GetServices<IHostedService>().OfType<StartupStoreCheck>());
        await reading.Task.WaitAsync(Patience);

        api.Dispose();

        Assert.True(check.ExecuteTask!.IsCanceled);
    }
}

using Xunit;

namespace RecipeVault.PostgresTests;

/// <summary>What the tests of the shares, the publications and the links do alike.</summary>
internal static class PostgresSharedStoreSteps
{
    /// <summary>Starts the call, waits until it stands at what the holder has, commits the holder, and returns the answer.</summary>
    public static async Task<T> BehindAsync<T>(this PostgresFixture fixture, Holder holder, Func<Task<T>> call)
    {
        var answer = Task.Run(call);
        await fixture.UntilBlockedAsync();
        Assert.False(answer.IsCompleted);
        await holder.CommitAsync();
        return await answer;
    }

    /// <summary>
    /// Makes the calls one by one, after each of which <paramref name="others"/> must be what it was. The names
    /// must be all the port's methods, so a new one fails here until it is added.
    /// </summary>
    public static async Task AssertEveryMethodLeavesAsync<TPort>(
        Func<Task<string>> others, params (string Method, Func<Task> Call)[] calls)
    {
        Assert.Equal(
            typeof(TPort).GetMethods().Where(m => !m.IsSpecialName).Select(m => m.Name).Distinct().Order(StringComparer.Ordinal),
            calls.Select(c => c.Method).Distinct().Order(StringComparer.Ordinal));
        var before = await others();
        Assert.NotEmpty(before);
        foreach (var (_, call) in calls)
        {
            await call();
            Assert.Equal(before, await others());
        }
    }
}

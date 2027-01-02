namespace RecipeVault.PostgresApiTests;

/// <summary>
/// The time of the app under test: six in the morning UTC of one fixed day when the first app starts, and it runs on
/// from there. The daily limits start again at midnight UTC, so with the real time a test that passed midnight read
/// more than it allows, or got a 200 for its 429. One for all apps of the run, because a test that starts a second
/// app on the same data must not go back in time. Timers are the system's, and so are the dates of sign-in tokens
/// and of files, which the app does not take from here.
/// </summary>
internal sealed class DaytimeClock : TimeProvider
{
    private static readonly DateTimeOffset Morning = new(2026, 3, 10, 6, 0, 0, TimeSpan.Zero);

    private readonly long _startedAt = System.GetTimestamp();

    private DaytimeClock()
    {
    }

    public static DaytimeClock Instance { get; } = new();

    public override DateTimeOffset GetUtcNow() => Morning + GetElapsedTime(_startedAt);
}

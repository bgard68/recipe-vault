namespace RecipeVault.Application.Freshness;

/// <summary>
/// When something was last changed, kept outside the database: so that what is in memory can be known to be
/// still right without waking a database that sleeps while nobody uses it.
/// <para>
/// A class and not an interface, because the interfaces of this layer are the ports that Infrastructure
/// implements and the web layer must not touch; a mark holds no data of anybody's.
/// </para>
/// </summary>
public abstract class ChangeMark
{
    /// <summary>To be called around a change. Never fails: a change must not be refused because of its mark.</summary>
    public abstract void Set();

    /// <summary>When it was last set. Null when that cannot be told; what is in memory must then count as old.</summary>
    public abstract DateTimeOffset? Last();
}

/// <summary>
/// A mark in this process's memory, for an app that runs once. Set at the start, because a change shortly
/// before it is not known of.
/// </summary>
public sealed class ProcessChangeMark(TimeProvider clock) : ChangeMark
{
    private long _ticks = clock.GetUtcNow().UtcTicks;

    public override void Set() => Interlocked.Exchange(ref _ticks, clock.GetUtcNow().UtcTicks);

    public override DateTimeOffset? Last() => new DateTimeOffset(Interlocked.Read(ref _ticks), TimeSpan.Zero);
}

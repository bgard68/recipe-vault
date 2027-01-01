using RecipeVault.Application.Freshness;

namespace RecipeVault.UnitTests;

/// <summary>A mark that several "processes" of one test share. Until it is set, the last change is long ago.</summary>
internal sealed class TestChangeMark(TimeProvider clock) : ChangeMark
{
    private DateTimeOffset _last = DateTimeOffset.UnixEpoch;

    public bool Unreadable { get; set; }

    public void Set(DateTimeOffset time) => _last = time;

    public override void Set() => Set(clock.GetUtcNow());

    public override DateTimeOffset? Last() => Unreadable ? null : _last;
}

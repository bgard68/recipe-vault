using RecipeVault.Application.Freshness;

namespace RecipeVault.Application.Publishing;

/// <summary>
/// Whether the public recipes in memory may stay when their <see cref="PublicRecipeCache.Lifetime"/> is over,
/// instead of being read again, which would wake a sleeping database for every visitor to the demo.
/// <para>
/// They may for <paramref name="keepFor"/>, but only while <paramref name="mark"/> says that nothing was
/// changed since they were read, by this process or by another one beside it. The mark is set before a change,
/// and the change can land a little later, even after its request was given up. So what was read within
/// <see cref="Settling"/> after a mark is read again after the usual lifetime. A recipe that is taken back is
/// therefore shown no longer than without this.
/// </para>
/// </summary>
public sealed class PublicRecipeUpkeep(ChangeMark mark, TimeSpan keepFor)
{
    /// <summary>Far longer than a change that was given up can take to land: the database itself ends it after a minute.</summary>
    public static readonly TimeSpan Settling = TimeSpan.FromMinutes(10);

    internal void BeforeChange() => mark.Set();

    public bool MayKeep(DateTimeOffset readAt, DateTimeOffset now) =>
        now >= readAt && now - readAt < keepFor && mark.Last() is { } changed && changed + Settling <= readAt;
}

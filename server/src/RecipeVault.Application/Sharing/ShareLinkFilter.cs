namespace RecipeVault.Application.Sharing;

/// <summary>
/// Says which links cannot exist, before the store is asked about them. This one lets every link through to
/// the store, which is right where a read costs next to nothing.
/// </summary>
public class ShareLinkFilter
{
    /// <summary>False only when there is certainly no link with this hash.</summary>
    public virtual Task<bool> MayExistAsync(string tokenHash, CancellationToken cancellationToken) => Task.FromResult(true);

    /// <summary>A link was made, and its owner does not have it yet.</summary>
    public virtual void LinkMade()
    {
    }

    /// <summary>The store has no link with this hash. No later one can have it, because every token is new.</summary>
    public virtual void Forget(string tokenHash)
    {
    }
}

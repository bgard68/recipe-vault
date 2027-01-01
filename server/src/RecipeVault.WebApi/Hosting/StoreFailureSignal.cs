using System.Data.Common;
using System.Threading.Channels;
using RecipeVault.Application.Recipes;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Tells <see cref="StoreFailureWatch"/> that a request failed because of the database. Any number of them
/// before it looks count as one. Nobody listens when the database is not PostgreSQL.
/// </summary>
internal sealed class StoreFailureSignal
{
    private readonly Channel<bool> _failures = Channel.CreateBounded<bool>(
        new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropWrite, SingleReader = true });

    /// <summary>
    /// Only unavailable and not throttled, which is a database that answers. An error of the driver that no
    /// store translates, such as a table that is gone, can be an outage too; whether it is, the watch finds out.
    /// </summary>
    public void Notice(Exception? error)
    {
        if (error is RecipeStoreException { Kind: RecipeStoreFailureKind.Unavailable } or DbException)
        {
            _failures.Writer.TryWrite(true);
        }
    }

    public ValueTask<bool> WaitAsync(CancellationToken cancellationToken) => _failures.Reader.ReadAsync(cancellationToken);
}

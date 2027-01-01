using Microsoft.AspNetCore.Authorization;
using RecipeVault.WebApi.Auth;

namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// Whose request the running code works for, so that what the driver reads can be counted for that caller. It
/// goes with the asynchronous flow and not with the thread or the connection, which others use next. Null for
/// work that is nobody's: what visitors share, and what runs in the background.
/// </summary>
/// <param name="Key">The user's id, or the address. Never logged.</param>
/// <param name="ByAddress">Whether <paramref name="Key"/> is an address.</param>
internal sealed record DatabaseCaller(string Key, bool ByAddress)
{
    private static readonly AsyncLocal<DatabaseCaller?> Running = new();

    public static DatabaseCaller? Current => Running.Value;

    /// <summary>Runs the rest of the request for this caller. Ends with the request, because the method is asynchronous.</summary>
    public async Task RunAsync(RequestDelegate next, HttpContext context)
    {
        Running.Value = this;
        await next(context);
    }

    /// <summary>
    /// The caller of a request: a shared link's by address, as everywhere, whoever is signed in; otherwise the
    /// signed-in user. Null for the rest, which is open to everyone and reads what is kept in memory.
    /// </summary>
    public static DatabaseCaller? Of(HttpContext context, DailyByteKind kind)
    {
        if (kind == DailyByteKind.Shared)
        {
            return new DatabaseCaller(ClientAddressKey.For(context.Connection.RemoteIpAddress), ByAddress: true);
        }

        var user = ClientUser.From(context.User);
        return user.IsAuthenticated && context.GetEndpoint()?.Metadata.GetMetadata<IAllowAnonymous>() is null
            ? new DatabaseCaller(user.UserId, ByAddress: false)
            : null;
    }
}

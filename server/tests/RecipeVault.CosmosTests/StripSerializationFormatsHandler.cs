using Microsoft.Azure.Cosmos;

namespace RecipeVault.CosmosTests;

/// <summary>
/// Emulator workaround, test client only. The Linux Cosmos DB emulator image this suite runs
/// against answers every query with 400 ("Invalid value ... for enum
/// SupportedSerializationFormats") because the SDK advertises binary encoding in the
/// <c>x-ms-cosmos-supported-serialization-formats</c> header. Removing the header makes the
/// emulator answer in JSON text, which is what Azure Cosmos DB does anyway. This is an emulator
/// limitation: production (RecipeVault.Infrastructure.DependencyInjection) talks to real Cosmos DB
/// and does not need, and must not get, this handler.
/// </summary>
internal sealed class StripSerializationFormatsHandler : RequestHandler
{
    private const string SerializationFormatsHeader = "x-ms-cosmos-supported-serialization-formats";

    public override Task<ResponseMessage> SendAsync(RequestMessage request, CancellationToken cancellationToken)
    {
        request.Headers.Remove(SerializationFormatsHeader);
        return base.SendAsync(request, cancellationToken);
    }
}

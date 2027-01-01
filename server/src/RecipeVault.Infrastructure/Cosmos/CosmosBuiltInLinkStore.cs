using System.Net;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Publishing;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The links in one document, beside the publications in the partition no user can have
/// (<see cref="Publication.Partition"/>). Its id starts as theirs do, so no recipe route reaches it
/// (<see cref="ReservedIds"/>), and its <c>docType</c> is its own, so no list of publications, also none of
/// an older version of the app, returns it. A throttled or unavailable store leaves as the Application's
/// exception (<see cref="CosmosStoreFailures"/>).
/// </summary>
public sealed class CosmosBuiltInLinkStore(Container container, TimeProvider? clock = null) : IBuiltInLinkStore
{
    /// <summary>No publication has it: theirs end in a hash.</summary>
    public const string DocumentId = CosmosPublicationStore.RecordIdPrefix + "builtins";

    private static readonly PartitionKey Partition = new(Publication.Partition);

    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    public async Task<VersionedBuiltInLinks?> GetAsync(CancellationToken cancellationToken) =>
        await ReadAsync(cancellationToken) is { } found
            ? new VersionedBuiltInLinks(found.Document.Value.ToLinks(), found.ETag)
            : null;

    public async Task<bool> TrySaveAsync(BuiltInLinks links, VersionedBuiltInLinks? replaces, CancellationToken cancellationToken)
    {
        if (replaces is null)
        {
            return await ChangeAsync(
                async token => await container.CreateItemStreamAsync(
                    Body(new StoredDocument<BuiltInLinksDocument>(BuiltInLinksDocument.From(links, before: null))), Partition, cancellationToken: token),
                whenGone: false,
                cancellationToken);
        }

        // Read again for the fields this version does not know, which the caller's copy has no place for.
        if (await ReadAsync(cancellationToken) is not { } stored || stored.ETag != replaces.Version)
        {
            return false;
        }

        // Nothing of somebody else's stays: this owner starts afresh.
        var document = stored.Document.Value.OwnerId == links.OwnerId
            ? stored.Document.WithValue(BuiltInLinksDocument.From(links, stored.Document.Value.Links))
            : new StoredDocument<BuiltInLinksDocument>(BuiltInLinksDocument.From(links, before: null));
        return await ChangeAsync(
            async token => await container.ReplaceItemStreamAsync(Body(document), DocumentId, Partition, IfMatch(replaces), token),
            whenGone: false,
            cancellationToken);
    }

    public Task<bool> TryDeleteAsync(VersionedBuiltInLinks stored, CancellationToken cancellationToken) =>
        ChangeAsync(
            async token => await container.DeleteItemStreamAsync(DocumentId, Partition, IfMatch(stored), token),
            whenGone: true,
            cancellationToken);

    private Task<(StoredDocument<BuiltInLinksDocument> Document, string ETag)?> ReadAsync(CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync<(StoredDocument<BuiltInLinksDocument>, string)?>(async token =>
        {
            using var response = await container.ReadItemStreamAsync(DocumentId, Partition, cancellationToken: token);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                return null;
            }

            response.EnsureSuccessStatusCode();
            var document = await JsonSerializer.DeserializeAsync<StoredDocument<BuiltInLinksDocument>>(response.Content, RecipeJson.Options, token)
                ?? throw new InvalidDataException("Cosmos DB returned an empty document of links.");
            return (document, response.Headers.ETag ?? throw new InvalidDataException("Cosmos DB returned the links without an ETag."));
        }, _clock, cancellationToken);

    /// <summary>True when done; false when another request got there first; <paramref name="whenGone"/> when there is no document.</summary>
    private Task<bool> ChangeAsync(
        Func<CancellationToken, Task<ResponseMessage>> change, bool whenGone, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(async token =>
        {
            using var response = await change(token);
            switch (response.StatusCode)
            {
                case HttpStatusCode.Conflict or HttpStatusCode.PreconditionFailed:
                    return false;
                case HttpStatusCode.NotFound:
                    return whenGone;
                default:
                    response.EnsureSuccessStatusCode();
                    return true;
            }
        }, _clock, cancellationToken);

    private static MemoryStream Body(StoredDocument<BuiltInLinksDocument> document) =>
        new(JsonSerializer.SerializeToUtf8Bytes(document, RecipeJson.Options));

    private static ItemRequestOptions IfMatch(VersionedBuiltInLinks stored) => new() { IfMatchEtag = stored.Version };
}

/// <summary>
/// The links as stored. <see cref="UserId"/> is the container's partition key, so here it holds
/// <see cref="Publication.Partition"/> and the user is in <see cref="OwnerId"/>.
/// </summary>
internal sealed record BuiltInLinksDocument(
    string Id,
    string UserId,
    string DocType,
    string OwnerId,
    IReadOnlyDictionary<string, StoredDocument<StoredBuiltInLink>?> Links) : IStoredBlank
{
    public const string LinksDocType = "builtin-links";

    /// <summary>Belongs to nobody, so one without its owner counts as empty.</summary>
    public static object Blank => new BuiltInLinksDocument(
        Id: "", UserId: "", DocType: "", OwnerId: "", new Dictionary<string, StoredDocument<StoredBuiltInLink>?>());

    public static BuiltInLinksDocument From(BuiltInLinks links, IReadOnlyDictionary<string, StoredDocument<StoredBuiltInLink>?>? before) => new(
        CosmosBuiltInLinkStore.DocumentId, Publication.Partition, LinksDocType, links.OwnerId, StoredBuiltInLink.From(links, before));

    public BuiltInLinks ToLinks() => new(OwnerId, StoredBuiltInLink.Read(Links));
}

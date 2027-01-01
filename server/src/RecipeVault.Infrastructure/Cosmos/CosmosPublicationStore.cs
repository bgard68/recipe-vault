using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Publishing;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The publications in the recipes container, all in one partition that no user can have
/// (<see cref="Publication.Partition"/>). Each is a document, and its picture a second one, written and
/// deleted in one transactional batch. Both have a <c>docType</c>, a different one so that listing reads
/// no picture, and a reserved id (<see cref="ReservedIds"/>). The id is a hash of whose recipe it is, so
/// one recipe can only have one publication however many requests make it at once. A throttled or
/// unavailable store leaves as the Application's exception (<see cref="CosmosStoreFailures"/>).
/// </summary>
public sealed class CosmosPublicationStore(Container container, TimeProvider? clock = null) : IPublicationStore
{
    private static readonly PartitionKey Partition = new(Publication.Partition);

    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    /// <summary>Start of the id of both documents; no recipe id can start with it.</summary>
    public const string RecordIdPrefix = "publication-";

    /// <summary>
    /// The time limit (<see cref="CosmosCallLimit"/>) is for each page, not for the whole list. Translated
    /// here as well, because a page that was refused (429) is only noticed outside the guard of its call.
    /// </summary>
    public Task<IReadOnlyList<VersionedPublication>> ListAsync(CancellationToken cancellationToken) =>
        CosmosStoreFailures.TranslateAsync(() => ReadAllAsync(cancellationToken));

    private async Task<IReadOnlyList<VersionedPublication>> ReadAllAsync(CancellationToken cancellationToken)
    {
        // Both filtered paths are indexed (infra/cosmos-indexing-policy.json).
        var query = new QueryDefinition("SELECT * FROM c WHERE c.userId = @partition AND c.docType = @docType")
            .WithParameter("@partition", Publication.Partition)
            .WithParameter("@docType", PublicationDocument.PublicationDocType);
        var found = new List<VersionedPublication>();
        await foreach (var publication in CosmosVersionedQuery.StreamAsync(
            container, query, Publication.Partition, ReadRow, _clock, cancellationToken))
        {
            found.Add(publication);
        }

        return found;
    }

    public Task<VersionedPublication?> GetAsync(string ownerId, string recipeId, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(async token =>
        {
            using var response = await container.ReadItemStreamAsync(RecordId(ownerId, recipeId), Partition, cancellationToken: token);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                return null;
            }

            response.EnsureSuccessStatusCode();
            var document = (await JsonSerializer.DeserializeAsync<StoredDocument<PublicationDocument>>(response.Content, RecipeJson.Options, token))?.Value
                ?? throw new InvalidDataException("Cosmos DB returned an empty publication.");
            return new VersionedPublication(
                document.ToPublication(),
                response.Headers.ETag ?? throw new InvalidDataException("Cosmos DB returned a publication without an ETag."));
        }, _clock, cancellationToken);

    public Task<bool> TrySaveAsync(
        Publication publication, VersionedPublication? replaces, PublicPhoto? photo, CancellationToken cancellationToken)
    {
        if (publication.Content.Photo != photo?.Hash)
        {
            throw new ArgumentException("A publication is saved with the picture it names.", nameof(photo));
        }

        // Written whole: publishing again starts afresh, without what a newer version of the app kept
        // about what it replaces.
        var id = RecordId(publication.OwnerId, publication.RecipeId);
        var content = JsonSerializer.SerializeToUtf8Bytes(PublicationDocument.From(id, publication), RecipeJson.Options);
        var picture = photo is null
            ? null
            : JsonSerializer.SerializeToUtf8Bytes(
                new PublicPhotoDocument(PhotoId(id), Publication.Partition, PublicPhotoDocument.PhotoDocType, photo.Hash, photo.Jpeg.ToArray()),
                RecipeJson.Options);

        return CosmosStoreFailures.GuardAsync(
            token => ExecuteAsync(
                batch => _ = replaces is null
                    ? batch.CreateItemStream(new MemoryStream(content))
                    : batch.ReplaceItemStream(id, new MemoryStream(content), IfMatch(replaces)),
                batch => _ = picture is not null ? batch.UpsertItemStream(new MemoryStream(picture))
                    : replaces?.Publication.Content.Photo is not null ? batch.DeleteItem(PhotoId(id))
                    : batch,
                whenGone: false,
                "a publication and its photo",
                token),
            _clock,
            cancellationToken);
    }

    public Task<bool> TryDeleteAsync(VersionedPublication stored, CancellationToken cancellationToken)
    {
        var id = RecordId(stored.Publication.OwnerId, stored.Publication.RecipeId);
        return CosmosStoreFailures.GuardAsync(
            token => ExecuteAsync(
                batch => batch.DeleteItem(id, IfMatch(stored)),
                batch => _ = stored.Publication.Content.Photo is not null ? batch.DeleteItem(PhotoId(id)) : batch,
                whenGone: true,
                "the end of a publication",
                token),
            _clock,
            cancellationToken);
    }

    public Task<PublicPhoto?> GetPhotoAsync(string ownerId, string recipeId, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(async token =>
        {
            using var response = await container.ReadItemStreamAsync(PhotoId(RecordId(ownerId, recipeId)), Partition, cancellationToken: token);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                return null;
            }

            response.EnsureSuccessStatusCode();
            var document = (await JsonSerializer.DeserializeAsync<StoredDocument<PublicPhotoDocument>>(response.Content, RecipeJson.Options, token))?.Value
                ?? throw new InvalidDataException("Cosmos DB returned an empty public photo.");
            return new PublicPhoto(document.Hash, document.Data);
        }, _clock, cancellationToken);

    /// <summary>
    /// The document's id: a hash, because the recipe id comes from the request's path and may hold
    /// characters, or a length, that an id cannot. The length in front keeps the two parts apart.
    /// </summary>
    internal static string RecordId(string ownerId, string recipeId) =>
        RecordIdPrefix + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(
            string.Create(CultureInfo.InvariantCulture, $"{ownerId.Length}:{ownerId}{recipeId}"))));

    /// <summary>The id of the picture of the publication with this id.</summary>
    internal static string PhotoId(string recordId) => recordId + "-photo";

    /// <summary>
    /// Both changes in one batch, the publication's first. True when done; false when the publication
    /// was created or changed meanwhile; <paramref name="whenGone"/> when it is not there any more.
    /// </summary>
    private async Task<bool> ExecuteAsync(
        Action<TransactionalBatch> changePublication,
        Action<TransactionalBatch>? changePhoto,
        bool whenGone,
        string what,
        CancellationToken cancellationToken)
    {
        var batch = container.CreateTransactionalBatch(Partition);
        changePublication(batch);
        changePhoto?.Invoke(batch);
        using var response = await batch.ExecuteAsync(cancellationToken);
        if (response.IsSuccessStatusCode)
        {
            return true;
        }

        switch (response.StatusCode)
        {
            case HttpStatusCode.Conflict or HttpStatusCode.PreconditionFailed:
                return false;
            case HttpStatusCode.NotFound when response.Count > 0 && response[0].StatusCode == HttpStatusCode.NotFound:
                return whenGone;
            case HttpStatusCode.NotFound when changePhoto is not null:
                // The publication is there and its picture is not, so there is only the one to change.
                return await ExecuteAsync(changePublication, changePhoto: null, whenGone, what, cancellationToken);
            default:
                throw new CosmosBatchException(response.StatusCode, response.RetryAfter, response.ActivityId, what);
        }
    }

    private static TransactionalBatchItemRequestOptions IfMatch(VersionedPublication stored) => new() { IfMatchEtag = stored.Version };

    private static VersionedPublication ReadRow(JsonElement row) => new(
        StoredDocument<PublicationDocument>.Read(row).Value.ToPublication(),
        row.TryGetProperty("_etag", out var etag) && etag.ValueKind == JsonValueKind.String
            ? etag.GetString()!
            : throw new InvalidDataException("Cosmos DB returned a publication without an ETag."));
}

/// <summary>
/// A publication as stored. <see cref="UserId"/> is the container's partition key, so here it holds
/// <see cref="Publication.Partition"/> and the user is in <see cref="OwnerId"/>.
/// </summary>
internal sealed record PublicationDocument(
    string Id,
    string UserId,
    string DocType,
    string OwnerId,
    string RecipeId,
    string PublicId,
    bool InDemo,
    bool ForNewAccounts,
    bool IncludesNotes,
    string PublishedAt,
    PublicRecipeContent Content,
    bool? AppPhoto) : IStoredBlank
{
    public const string PublicationDocType = "publication";

    private static readonly PublicRecipeContent BlankContent = (PublicRecipeContent)StoredDefaults.Of(typeof(PublicRecipeContent))!;

    /// <summary>Belongs to nobody, so one without its owner is never shown.</summary>
    public static object Blank => new PublicationDocument(
        Id: "", UserId: "", DocType: "", OwnerId: "", RecipeId: "", PublicId: "",
        InDemo: false, ForNewAccounts: false, IncludesNotes: false, PublishedAt: "", BlankContent, AppPhoto: null);

    public static PublicationDocument From(string id, Publication publication) => new(
        id,
        Publication.Partition,
        PublicationDocType,
        publication.OwnerId,
        publication.RecipeId,
        publication.PublicId,
        publication.InDemo,
        publication.ForNewAccounts,
        publication.IncludesNotes,
        publication.PublishedAt,
        publication.Content,
        publication.AppPhoto ? true : null);

    public Publication ToPublication() =>
        new(OwnerId, RecipeId, PublicId, InDemo, ForNewAccounts, IncludesNotes, PublishedAt, Content) { AppPhoto = AppPhoto == true };
}

/// <summary>The picture of a publication as stored. <see cref="Data"/> is base64 in the JSON.</summary>
internal sealed record PublicPhotoDocument(string Id, string UserId, string DocType, string Hash, byte[] Data) : IStoredBlank
{
    public const string PhotoDocType = "publication-photo";

    /// <summary>The hash is no picture's, so a document without its fields is never shown.</summary>
    public static object Blank => new PublicPhotoDocument(Id: "", UserId: "", DocType: "", Hash: "", Data: []);
}

using System.Globalization;
using System.Net;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// The paged recipe list in Cosmos DB, on the SDK's continuation token. The query is the unpaged
/// list's (the user's partition, recipes only, newest <c>updatedAt</c> first), on indexed paths
/// only (infra/cosmos-indexing-policy.json). The filters (search, category, favorites) are applied
/// in memory with the same <see cref="RecipeQuery.Apply"/> as the unpaged list, because the
/// fields they read are deliberately not indexed.
/// <para>
/// The query is read in chunks: without filters a chunk is the page size, so a page is one
/// round trip that reads exactly the recipes it returns. With filters a chunk is at least
/// <see cref="FilteredChunk"/>, and at most <see cref="MaxChunksPerPage"/> chunks are read per
/// page, so a search that matches little costs a bounded number of reads (at most 1000 documents,
/// the per-user cap) and may return a short or empty page that still has a next one. When a page
/// fills part-way through a chunk, the token says where: the chunk's own Cosmos DB token, the
/// chunk size, and how many of its documents were already used. Every read names the user's
/// partition key, so no token, however made, can read another user's documents.
/// </para>
/// <para>
/// A page that resumes part-way through a chunk re-reads the chunk and skips the documents already
/// used, so, as with <see cref="OffsetRecipePages"/>, a walk over a list that changes between
/// pages can repeat or miss a recipe for each change: a recipe saved, edited (which moves it to
/// the top) or deleted ahead of the resume point shifts what the skip lands on. A client should
/// de-duplicate by id, and a recipe edited during a walk may be missing until the next full load.
/// Over a list that does not change, every recipe comes exactly once.
/// </para>
/// <para>
/// A failure that is the store's state (429, 503, 408, no answer in time) leaves as <see cref="RecipeStoreException"/>,
/// as through <see cref="CosmosFailureTranslatingRecipeRepository"/>; a token Cosmos DB refuses
/// (see <see cref="IsRefusedToken"/>) is the caller's mistake and comes back as null.
/// </para>
/// </summary>
public sealed class CosmosRecipePages(Container container, TimeProvider? clock = null) : IRecipePageReader
{
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    /// <summary>Smallest chunk read for a filtered page.</summary>
    public const int FilteredChunk = 50;

    /// <summary>Most chunks read for one page.</summary>
    public const int MaxChunksPerPage = 5;

    /// <summary>Largest chunk: the largest page.</summary>
    private const int MaxChunk = RecipePageService.MaxLimit;

    public Task<RecipePage?> ReadPageAsync(
        string userId,
        RecipeQuery query,
        int limit,
        string? storeToken,
        CancellationToken cancellationToken)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(limit, MaxChunk);
        return ReadAsync(userId, query, limit, storeToken, cancellationToken);
    }

    private async Task<RecipePage?> ReadAsync(
        string userId,
        RecipeQuery query,
        int limit,
        string? storeToken,
        CancellationToken cancellationToken)
    {
        Position position;
        if (storeToken is null)
        {
            position = new Position(query == RecipeQuery.None ? limit : Math.Max(limit, FilteredChunk), 0, null);
        }
        else if (Position.Parse(storeToken) is { } parsed)
        {
            position = parsed;
        }
        else
        {
            return null;
        }

        var found = new List<VersionedRecipe>(limit);
        for (var chunkNumber = 0; chunkNumber < MaxChunksPerPage; chunkNumber++)
        {
            // The one call to the store here, each chunk with the whole time limit to itself.
            var from = position;
            if (await CosmosStoreFailures.GuardAsync(token => ReadChunkAsync(userId, from, token), _clock, cancellationToken) is not { } chunk)
            {
                return null;
            }

            var matching = query.Apply(chunk.Documents).Select(r => r.Recipe.Id).ToHashSet(StringComparer.Ordinal);
            for (var index = position.Skip; index < chunk.Documents.Count; index++)
            {
                var document = chunk.Documents[index];
                if (!matching.Contains(document.Recipe.Id))
                {
                    continue;
                }

                found.Add(document);
                if (found.Count == limit)
                {
                    var resume = index + 1 < chunk.Documents.Count
                        ? position with { Skip = index + 1 }
                        : chunk.Next is null ? null : position with { Skip = 0, CosmosToken = chunk.Next };
                    return new RecipePage(found, resume?.Format());
                }
            }

            if (chunk.Next is null)
            {
                return new RecipePage(found, null);
            }

            position = position with { Skip = 0, CosmosToken = chunk.Next };
        }

        return new RecipePage(found, position.Format());
    }

    /// <summary>
    /// One chunk from <paramref name="position"/>'s Cosmos DB token: its documents and the token
    /// after it (null at the end); null when Cosmos DB refuses the token.
    /// </summary>
    private async Task<Chunk?> ReadChunkAsync(string userId, Position position, CancellationToken cancellationToken)
    {
        // The unpaged list's query (CosmosRecipeRepository.ListVersionedByUserAsync), in the user's partition.
        var query = new QueryDefinition(
                "SELECT * FROM c WHERE c.userId = @userId AND NOT IS_DEFINED(c.docType) ORDER BY c.updatedAt DESC")
            .WithParameter("@userId", userId);
        var options = new QueryRequestOptions
        {
            PartitionKey = new PartitionKey(userId),
            MaxItemCount = position.Size,

            // Asks for tokens of at most 1 KB. Not relied on: whether the SDK applies it to this
            // query is not verified, and the token measured on the emulator is under 200
            // characters without it mattering (CosmosRecipePagesTests). A token too long to hand
            // to a client is refused by RecipePageService as a 503, never truncated.
            ResponseContinuationTokenLimitInKb = 1,
        };

        // The stream iterator reports a refused token as a 400 response rather than throwing
        // (checked on the emulator for every shape in CosmosRecipePagesTests; none threw), so
        // there is no catch here: anything thrown is not a token refusal and propagates.
        using var iterator = container.GetItemQueryStreamIterator(query, position.CosmosToken, options);
        using var response = await iterator.ReadNextAsync(cancellationToken);
        if (position.CosmosToken is not null && IsRefusedToken(response))
        {
            return null;
        }

        response.EnsureSuccessStatusCode();
        using var page = await JsonDocument.ParseAsync(response.Content, cancellationToken: cancellationToken);
        var documents = page.RootElement.GetProperty("Documents").EnumerateArray().Select(CosmosVersionedQuery.Read).ToList();
        return new Chunk(documents, string.IsNullOrEmpty(response.ContinuationToken) ? null : response.ContinuationToken);
    }

    /// <summary>
    /// Whether <paramref name="response"/> is Cosmos DB refusing the continuation token sent with
    /// it. The query is fixed and its one parameter is the signed-in user's id, so with a token
    /// sent these two 400s are the token's fault -- a client's malformed or hand-made token -- and
    /// the caller answers 400. Each was seen on the emulator for the shapes named (pinned by
    /// CosmosRecipePagesTests); any other status or sub-status propagates.
    /// </summary>
    private static bool IsRefusedToken(ResponseMessage response) =>
        response.StatusCode == HttpStatusCode.BadRequest
        && response.Headers[SubStatusHeader] switch
        {
            // The SDK refused the token before sending anything: not JSON, the wrong JSON type
            // (a number, huge or not, true, null, a string, [], {}), an array of non-objects, an
            // object missing "token" or "range" or with a wrong-typed range, or a truncated token.
            SdkMalformedToken => true,

            // The service refused the token the SDK passed on: a junk or tampered inner token
            // (another resource id, out-of-range counters, a 1500-character token), or JSON
            // nested past the service's limit.
            ServiceRefusedToken => true,
            _ => false,
        };

    private const string SubStatusHeader = "x-ms-substatus";

    /// <summary>The SDK's sub-status for a continuation token it cannot parse ("Malformed Continuation Token").</summary>
    private const string SdkMalformedToken = "20007";

    /// <summary>A 400 from the service itself, which for this fixed query only the token can cause.</summary>
    private const string ServiceRefusedToken = "0";

    private sealed record Chunk(IReadOnlyList<VersionedRecipe> Documents, string? Next);

    /// <summary>
    /// Where a page starts: the chunk size, how many of the chunk's documents were already used,
    /// and the Cosmos DB token the chunk is read from (null for the list's start). As text,
    /// <c>size.skip.token</c>; the token is the SDK's own, opaque here.
    /// </summary>
    private sealed record Position(int Size, int Skip, string? CosmosToken)
    {
        public string Format() =>
            string.Create(CultureInfo.InvariantCulture, $"{Size}.{Skip}.{CosmosToken}");

        public static Position? Parse(string text)
        {
            var parts = text.Split('.', 3);
            if (parts.Length != 3
                || !TryParseCount(parts[0], out var size)
                || !TryParseCount(parts[1], out var skip)
                || size is < 1 or > MaxChunk
                || skip >= size)
            {
                return null;
            }

            return new Position(size, skip, parts[2].Length == 0 ? null : parts[2]);
        }

        private static bool TryParseCount(string text, out int value)
        {
            value = 0;
            return text.Length is > 0 and <= 3
                && text.All(char.IsAsciiDigit)
                && int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out value);
        }
    }
}

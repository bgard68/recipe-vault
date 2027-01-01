using System.Buffers.Text;
using System.Text;
using System.Text.Unicode;
using RecipeVault.Application.Recipes;

namespace RecipeVault.Infrastructure.Postgres;

/// <summary>
/// The paged recipe list in PostgreSQL. A page starts after the last recipe the one before it looked at, by
/// <c>updatedAt</c> and id, and not at a number, so a recipe that is added or deleted meanwhile makes no
/// other appear twice or not at all. Only a recipe that is itself edited during a walk moves, to the top.
/// <para>
/// The filters are applied here, with the same <see cref="RecipeQuery.Apply"/> as for the unpaged list. A
/// filtered page reads at most <see cref="MaxChunksPerPage"/> chunks, as Cosmos DB's does, so it can be
/// short or empty and still have a next one.
/// </para>
/// </summary>
internal sealed class PostgresRecipePages(PostgresDatabase database) : IRecipePageReader
{
    /// <summary>Fewest recipes read at once for a filtered page.</summary>
    public const int FilteredChunk = 50;

    /// <summary>Most chunks read for one page.</summary>
    public const int MaxChunksPerPage = 5;

    public Task<RecipePage?> ReadPageAsync(
        string userId, RecipeQuery query, int limit, string? storeToken, CancellationToken cancellationToken)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(limit, RecipePageService.MaxLimit);
        DocumentPosition? start = null;
        if (storeToken is not null)
        {
            start = PageToken.Parse(storeToken);
            if (start is null)
            {
                return Task.FromResult<RecipePage?>(null);
            }
        }

        return database.ReadLongAsync<RecipePage?>(
            userId, async (documents, token) => await ReadAsync(documents, query, limit, start, token), cancellationToken);
    }

    private static async Task<RecipePage> ReadAsync(
        DocumentReader documents, RecipeQuery query, int limit, DocumentPosition? position, CancellationToken cancellationToken)
    {
        var chunkSize = query == RecipeQuery.None ? limit : Math.Max(limit, FilteredChunk);
        var found = new List<VersionedRecipe>(limit);
        for (var chunk = 0; chunk < MaxChunksPerPage; chunk++)
        {
            // One more than the chunk, to know whether there is a next one.
            var rows = await documents.PageAsync(DocumentTypes.Recipe, position, chunkSize + 1, cancellationToken);
            foreach (var (index, row) in rows.Take(chunkSize).Index())
            {
                position = new DocumentPosition(row.SortKey, row.Id);
                found.AddRange(query.Apply([StoredPostgresRecipe.Read(row)]));
                if (found.Count == limit)
                {
                    return new RecipePage(found, index + 1 < rows.Count ? PageToken.Format(position.Value) : null);
                }
            }

            if (rows.Count <= chunkSize)
            {
                return new RecipePage(found, null);
            }
        }

        return new RecipePage(found, PageToken.Format(position!.Value));
    }

    /// <summary>
    /// A position as text: <c>k1.&lt;sort key&gt;.&lt;id&gt;</c>, both in base64url. A client can send any, and
    /// whatever it says, the page is read from the signed-in user's partition.
    /// </summary>
    private static class PageToken
    {
        private const string Prefix = "k1";

        public static string Format(DocumentPosition position) => $"{Prefix}.{Encode(position.SortKey)}.{Encode(position.Id)}";

        public static DocumentPosition? Parse(string token) =>
            token.Split('.') is [Prefix, var sortKey, var id] && Decode(sortKey) is { } key && Decode(id) is { Length: > 0 } after
                ? new DocumentPosition(key, after)
                : null;

        private static string Encode(string text) => Base64Url.EncodeToString(Encoding.UTF8.GetBytes(text));

        private static string? Decode(string text)
        {
            if (!Base64Url.IsValid(text))
            {
                return null;
            }

            var bytes = Base64Url.DecodeFromChars(text);
            return Utf8.IsValid(bytes) && !bytes.Contains((byte)0) ? Encoding.UTF8.GetString(bytes) : null;
        }
    }
}

using System.Net;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.DeletedRecipes;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// Erases everything that one user has of the deleted recipes, markers too, at a pace that leaves the
/// database free for the others (<see cref="CosmosErasePace"/>). Apart from
/// <see cref="CosmosDeletedRecipeStore"/>, whose changes are of one recipe and all or nothing; this is
/// neither. Repeating it finishes one that stopped half-way.
/// </summary>
/// <param name="container">The recipes container.</param>
/// <param name="clock">For the pace and the time limit of each round trip.</param>
internal sealed class CosmosDeletedRecipeEraser(Container container, TimeProvider clock)
{
    /// <summary>One for the app, because the store that holds this is a singleton (DependencyInjection.cs).</summary>
    private readonly CosmosErasePace _pace = new(clock);

    public async Task EraseAsync(string userId, CancellationToken cancellationToken)
    {
        // Nothing to erase is the usual case for "delete my data", and must not wait for another user's erase.
        if ((await ReadAllAsync(userId, cancellationToken)).Ids.Count == 0)
        {
            return;
        }

        await _pace.RunAsync(
            async () =>
            {
                // Read again: the same user's request before this one may have erased them during the wait.
                var (ids, bytes) = await ReadAllAsync(userId, cancellationToken);
                var chargePerSecond = ChargePerSecond(bytes, ids.Count);

                // By id, so a stop half-way leaves at most one recipe in part, and one at a time, as
                // CosmosUserDataEraser does. The pace waits outside the guard, whose time limit is for the
                // database's answer.
                foreach (var id in ids.Order(StringComparer.Ordinal))
                {
                    await _pace.DeleteAsync(
                        chargePerSecond, () => DeleteOneAsync(userId, id, null, cancellationToken), cancellationToken);
                }
            },
            cancellationToken);
    }

    /// <summary>
    /// Deletes one document, not paced. What it cost, in request units. Gone already, or no longer at
    /// <paramref name="etag"/> when one is given, is fine.
    /// </summary>
    public Task<double> DeleteOneAsync(string userId, string id, string? etag, CancellationToken cancellationToken) =>
        CosmosStoreFailures.GuardAsync(
            async token =>
            {
                var options = etag is null ? null : new ItemRequestOptions { IfMatchEtag = etag };
                using var response = await container.DeleteItemStreamAsync(id, new PartitionKey(userId), options, token);
                if (response.StatusCode is not (HttpStatusCode.NotFound or HttpStatusCode.PreconditionFailed))
                {
                    response.EnsureSuccessStatusCode();
                }

                return response.Headers.RequestCharge;
            },
            clock,
            cancellationToken);

    /// <summary>
    /// The ids of everything of this feature that the user has, and the bytes the headers name. In full, so
    /// that no delete runs under an open query.
    /// </summary>
    private async Task<(List<string> Ids, long Bytes)> ReadAllAsync(string userId, CancellationToken cancellationToken)
    {
        var query = new QueryDefinition(
                "SELECT c.id, c.bytes FROM c WHERE c.userId = @userId AND c.docType IN ('deleted-recipe', 'deleted-body', 'deleted-photo', 'deleted-restored')")
            .WithParameter("@userId", userId);
        var ids = new List<string>();
        var bytes = 0L;
        await foreach (var row in CosmosVersionedQuery.StreamAsync(
            container,
            query,
            userId,
            row => (Id: row.GetProperty("id").GetString()!, Bytes: BytesOf(row)),
            clock,
            cancellationToken))
        {
            // By the form of the id too: what is read here is deleted, and that must never be a recipe.
            if (row.Id.StartsWith(DeletedRecipe.IdPrefix, StringComparison.Ordinal))
            {
                ids.Add(row.Id);
                bytes += row.Bytes;
            }
        }

        return (ids, bytes);
    }

    /// <summary>What an entry says of its size; 0 when that is no whole number, which must not stop the erasing.</summary>
    private static long BytesOf(JsonElement row) =>
        row.TryGetProperty("bytes", out var size) && size.ValueKind == JsonValueKind.Number && size.TryGetInt64(out var bytes)
            ? bytes
            : 0;

    /// <summary>
    /// How many request units a second deleting everything takes, on average. All users share 400, so it is
    /// 200, and more only when it would otherwise take over a minute: the web app waits 90 seconds. Never over
    /// 300, which leaves 100 for the others. Measured on the emulator on 2026-12-31: 0.72 RU for 1,000 bytes of
    /// the largest entries (0.53 of 100 entries of 200 KB), so 20 MB of them take a minute at about 240 RU/s.
    /// CosmosDeletedRecipeTests prints both: Emptying_a_very_large_entry_is_measured and
    /// The_list_of_100_costs_the_same_however_large_the_recipes_are.
    /// </summary>
    private static double ChargePerSecond(long bytes, int documents)
    {
        const double chargePerByte = 0.00072;
        const double chargePerDocument = 6;
        const double seconds = 60;
        return Math.Clamp(((bytes * chargePerByte) + (documents * chargePerDocument)) / seconds, 200, 300);
    }
}

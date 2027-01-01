using System.Net;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using RecipeVault.Application.Recipes;
using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>
/// Deletes one recipe, and its picture with it in one transactional batch: both or neither. The two
/// share the user's partition, so an app that stops half-way cannot leave a picture that nobody can
/// open and that still counts toward the user's limit.
/// <para>
/// Which recipes have a picture is read first, about one request unit for a small recipe and more for a
/// large one: a batch that names a missing picture would fail, at the cost of a write, for every recipe
/// without one. The read is only a hint, and the write decides the outcome. A picture saved between the
/// two, or one the read was too old to show, is left to the Application's clean-up after the delete. A
/// conditional delete is refused when that picture gave the recipe a newer version than the caller's.
/// </para>
/// </summary>
internal static class CosmosRecipeDeletion
{
    /// <summary>Conditional on the ETag when <paramref name="version"/> is given (412 is a conflict).</summary>
    public static async Task<DeleteStatus> DeleteAsync(
        Container container, string userId, string id, string? version, CancellationToken cancellationToken)
    {
        if (ReservedIds.IsReserved(id))
        {
            return DeleteStatus.NotFound;
        }

        if (await NamesPhotoAsync(container, userId, id, cancellationToken) &&
            await DeleteWithPhotoAsync(container, userId, id, version, cancellationToken) is { } outcome)
        {
            return outcome;
        }

        return await DeleteAloneAsync(container, userId, id, version, cancellationToken);
    }

    /// <summary>Looks at nothing but the picture's name, so a recipe damaged elsewhere can still be deleted.</summary>
    private static async Task<bool> NamesPhotoAsync(Container container, string userId, string id, CancellationToken cancellationToken)
    {
        using var response = await container.ReadItemStreamAsync(id, new PartitionKey(userId), cancellationToken: cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return false;
        }

        response.EnsureSuccessStatusCode();
        using var recipe = await JsonDocument.ParseAsync(response.Content, cancellationToken: cancellationToken);
        return recipe.RootElement.TryGetProperty("photo", out var photo) && photo.ValueKind == JsonValueKind.String;
    }

    /// <summary>Null, with nothing deleted, when one of the two is not there: then there is at most the recipe to delete.</summary>
    private static async Task<DeleteStatus?> DeleteWithPhotoAsync(
        Container container, string userId, string id, string? version, CancellationToken cancellationToken)
    {
        var options = version is null ? null : new TransactionalBatchItemRequestOptions { IfMatchEtag = version };
        using var response = await container.CreateTransactionalBatch(new PartitionKey(userId))
            .DeleteItem(id, options)
            .DeleteItem(CosmosRecipePhotoStore.RecordId(id))
            .ExecuteAsync(cancellationToken);
        switch (response.StatusCode)
        {
            case HttpStatusCode.NotFound:
                return null;
            case HttpStatusCode.PreconditionFailed:
                return DeleteStatus.Conflict;
            default:
                CosmosBatchException.ThrowIfFailed(response, "deleting a recipe and its photo");
                return DeleteStatus.Deleted;
        }
    }

    private static async Task<DeleteStatus> DeleteAloneAsync(
        Container container, string userId, string id, string? version, CancellationToken cancellationToken)
    {
        var options = version is null ? null : new ItemRequestOptions { IfMatchEtag = version };
        using var response = await container.DeleteItemStreamAsync(id, new PartitionKey(userId), options, cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return DeleteStatus.NotFound;
        }

        if (response.StatusCode == HttpStatusCode.PreconditionFailed)
        {
            return DeleteStatus.Conflict;
        }

        response.EnsureSuccessStatusCode();
        return DeleteStatus.Deleted;
    }
}

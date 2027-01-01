using System.Text;
using Microsoft.Extensions.DependencyInjection;
using RecipeVault.Application.Account;
using RecipeVault.Application.DeletedRecipes;
using RecipeVault.Application.Idempotency;
using RecipeVault.Application.Photos;
using RecipeVault.Application.Recipes;
using RecipeVault.Application.Sharing;
using RecipeVault.Application.UserDocuments;
using RecipeVault.Domain.Kitchen;
using RecipeVault.Infrastructure.Postgres;
using RecipeVault.Infrastructure.Postgres.Backup;
using RecipeVault.Tests;
using Xunit;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>
/// Every way in which data leaves the database counts as a change, so a newer backup follows, without it. On
/// that rests the promise of how long deleted data can stay in a backup.
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class BackupDeletionTests(PostgresFixture fixture)
{
    private static readonly CancellationToken None = CancellationToken.None;

    private static async Task<TableSummary> SummaryAsync(BackupDatabase database)
    {
        await using var connection = await database.Source.OpenConnectionAsync();
        return await BackupSql.SummaryAsync(connection, None);
    }

    /// <summary>Does it, and fails unless the check that decides about a new backup sees a difference.</summary>
    private static async Task SeenAsync(BackupDatabase database, string what, Func<Task> change)
    {
        var before = await SummaryAsync(database);
        await change();
        Assert.True(before.Fingerprint != (await SummaryAsync(database)).Fingerprint, $"Not seen: {what}");
    }

    [Fact]
    public async Task Every_deletion_through_the_stores_is_seen_and_the_next_backup_is_without_the_user()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        await using var services = new ServiceCollection()
            .AddSingleton<TimeProvider>(setUp.Clock)
            .AddPostgresStores(database.Options)
            .AddSingleton<RecipeSharingService>()
            .AddSingleton<UserDataService>()
            .BuildServiceProvider();
        var recipes = services.GetRequiredService<IRecipeRepository>();
        var photos = services.GetRequiredService<IRecipePhotoStore>();
        var deleted = services.GetRequiredService<IDeletedRecipeStore>();
        var shares = services.GetRequiredService<IRecipeShareStore>();
        var keys = services.GetRequiredService<IIdempotencyStore>();
        var documents = services.GetRequiredService<IUserDocumentStore>();
        var user = TestRecipes.NewUserId("gone");
        var now = setUp.Clock.GetUtcNow();
        await database.PutAsync("somebody-else", "r-1");

        for (var i = 1; i <= 4; i++)
        {
            var saved = await recipes.UpsertAsync(TestRecipes.Make(user, $"r-{i}"), None);
            var photo = TestJpeg.Photo(i);
            await photos.TrySaveAsync(saved.Recipe with { Photo = photo.Hash }, saved.Version, photo, None);
        }

        var share = new RecipeShare(user, "r-4", new string('a', 64), "2025-01-01T00:00:00.000Z");
        Assert.True(await shares.TrySaveAsync(share, version: null, None));
        await keys.TryCreateAsync(new IdempotencyRecord(IdempotencyKey.RecordIdPrefix + new string('a', 64), user, "create", "hash", "completed", now, now), None);
        await documents.TryCreateAsync(user, UserDocumentKinds.MealPlan.Name, MealPlan.Empty, None);
        await documents.TryCreateAsync(user, UserDocumentKinds.ShoppingList.Name, MealPlan.Empty, None);
        await setUp.NextDayAsync();
        Assert.True(await HoldsAsync(setUp.Backups[^1], user));

        var account = services.GetRequiredService<UserDataService>();
        string? kept = null;
        await SeenAsync(database, "a recipe to Recently deleted", async () => kept = (await deleted.MoveAsync(user, "r-1", null, now, None)).DeletedId);
        await deleted.MoveAsync(user, "r-2", null, now, None);
        await SeenAsync(database, "one out of Recently deleted", () => deleted.RemoveAsync(user, kept!, None));
        await SeenAsync(database, "a picture", async () =>
        {
            var current = (await recipes.GetForUpdateAsync(user, "r-3", None))!;
            await photos.TryRemoveAsync(current.Recipe with { Photo = null }, current.Version, None);
        });
        await SeenAsync(database, "delete my data: meal plan", () => account.DeleteAsync(user, UserDataParts.MealPlan, None));
        await SeenAsync(database, "delete my data: shopping list", () => account.DeleteAsync(user, UserDataParts.ShoppingList, None));
        await SeenAsync(database, "delete my data: all of Recently deleted", () => deleted.RemoveAllAsync(user, None));
        await SeenAsync(database, "delete my data: recipes", () => account.DeleteAsync(user, UserDataParts.Recipes, None));

        await setUp.NextDayAsync();
        Assert.Equal(2, setUp.Backups.Count);
        Assert.False(await HoldsAsync(setUp.Backups[^1], "gone-"));
        Assert.True(await HoldsAsync(setUp.Backups[^1], "somebody-else"));
    }

    [Fact]
    public async Task What_expires_is_seen_though_nobody_deleted_it()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        using var setUp = new BackupSetUp(database.Source);
        await database.PutAsync("user-1", "stays");
        await database.PutAsync("user-1", "EXPIRES", expiresAt: setUp.Clock.GetUtcNow().AddDays(2));
        await setUp.NextDayAsync();

        await setUp.NextDayAsync();

        Assert.Equal(2, setUp.Backups.Count);
        Assert.False(await HoldsAsync(setUp.Backups[^1], "EXPIRES"));
    }

    [Fact]
    public async Task Any_single_row_that_goes_is_seen_and_so_is_one_that_goes_while_another_comes()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        string[] kinds =
        [
            "recipe", "photo", "share", "share-lookup", "idempotency", "user-document", "samples-marker",
            "publication", "publication-photo", "builtin-links", "deleted-of-any-kind",
        ];
        foreach (var kind in kinds)
        {
            await database.PutAsync("user-1", kind);
            await database.RunAsync($"UPDATE recipevault.documents SET doc_type = '{kind}' WHERE id = '{kind}'");
        }

        foreach (var kind in kinds)
        {
            await SeenAsync(database, kind, async () =>
            {
                await database.RunAsync($"DELETE FROM recipevault.documents WHERE id = '{kind}'");
                await database.PutAsync("user-1", $"new-{kind}");
            });
            await SeenAsync(database, kind, () => database.RunAsync($"DELETE FROM recipevault.documents WHERE id = 'new-{kind}'"));
        }
    }

    private static async Task<bool> HoldsAsync(string file, string text)
    {
        await using var backup = await BackupFile.OpenAsync(file, TestKeys.Private, None);
        using var documents = new MemoryStream();
        await backup.ReadAsync(documents, None);
        return documents.ToArray().AsSpan().IndexOf(Encoding.UTF8.GetBytes(text)) >= 0;
    }
}

using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using Npgsql;
using NpgsqlTypes;
using Xunit;
using Xunit.Abstractions;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>
/// What a backup of about 40 MB costs. The memory is asserted. The processor time is only written to the
/// test's output, because it depends on the machine; to read it, run this class by itself
/// (POSTGRES_TEST_FILTER=FullyQualifiedName~BackupCostTests).
/// </summary>
[Collection(PostgresCollection.Name)]
public sealed class BackupCostTests(PostgresFixture fixture, ITestOutputHelper output)
{
    private const int Pictures = 150;
    private const int PictureBytes = 240_000;
    private const int Recipes = 1500;

    private static readonly string[] Words =
        "butter flour sugar salt pepper onion garlic chicken bake stir until golden minutes oven bowl whisk cup teaspoon fresh chopped".Split(' ');

    [Fact]
    public async Task Forty_megabytes_pass_through_a_small_buffer()
    {
        await using var database = await BackupDatabase.CreateAsync(fixture);
        await FillAsync(database);
        using var setUp = new BackupSetUp(database.Source);

        // The first one in this process, so with what the runtime compiles on the way, as after a start of the app.
        for (var run = 1; run <= 4; run++)
        {
            await database.PutAsync("user-0", $"run-{run}");
            var allocated = GC.GetTotalAllocatedBytes(precise: true);
            var processor = Process.GetCurrentProcess().TotalProcessorTime;
            var clock = Stopwatch.StartNew();

            var file = await setUp.NextDayAsync();

            output.WriteLine(
                $"Run {run}: {(Process.GetCurrentProcess().TotalProcessorTime - processor).TotalMilliseconds:F0} ms processor time, "
                + $"{clock.ElapsedMilliseconds} ms in all, {(GC.GetTotalAllocatedBytes(precise: true) - allocated) / 1e6:F1} MB allocated, "
                + $"{new FileInfo(file).Length / 1e6:F1} MB file");
            Assert.InRange(new FileInfo(file).Length, 35_000_000, 45_000_000);
            Assert.InRange(GC.GetTotalAllocatedBytes(precise: true) - allocated, 0, 20_000_000);
        }
    }

    private static async Task FillAsync(BackupDatabase database)
    {
        var random = new Random(1);
        await using var connection = await database.Admin.OpenConnectionAsync();
        await using var import = await connection.BeginBinaryImportAsync(
            "COPY recipevault.documents (partition, id, doc_type, body, data, version, updated_at) FROM STDIN (FORMAT BINARY)");
        for (var i = 0; i < Pictures + Recipes; i++)
        {
            var isPicture = i < Pictures;
            await import.StartRowAsync();
            await import.WriteAsync($"user-{i % 7}", NpgsqlDbType.Text);
            await import.WriteAsync($"{(isPicture ? "photo" : "recipe")}-{i:D5}", NpgsqlDbType.Text);
            await import.WriteAsync(isPicture ? "photo" : "recipe", NpgsqlDbType.Text);
            await import.WriteAsync(isPicture ? "{}" : Recipe(random), NpgsqlDbType.Text);
            if (isPicture)
            {
                await import.WriteAsync(RandomNumberGenerator.GetBytes(PictureBytes), NpgsqlDbType.Bytea);
            }
            else
            {
                await import.WriteNullAsync();
            }

            await import.WriteAsync($"\"{Guid.NewGuid():N}\"", NpgsqlDbType.Text);
            await import.WriteAsync(DateTime.UtcNow, NpgsqlDbType.TimestampTz);
        }

        await import.CompleteAsync();
    }

    /// <summary>About 3 KB of words, which get smaller as real text does.</summary>
    private static string Recipe(Random random)
    {
        var text = new StringBuilder("{\"title\":\"");
        for (var i = 0; i < 500; i++)
        {
            text.Append(Words[random.Next(Words.Length)]).Append(' ');
        }

        return text.Append("\"}").ToString();
    }
}

using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using RecipeVault.Infrastructure.Postgres.Backup;
using Xunit;

namespace RecipeVault.PostgresTests.Backup;

/// <summary>A file that is not exactly as it was written does not open, whatever was done to it. Needs no database.</summary>
public sealed class BackupFileTests : IDisposable
{
    private readonly string _path = Path.Combine(Path.GetTempPath(), $"rv-{Guid.NewGuid():N}{BackupFolder.Ending}");

    public void Dispose() => File.Delete(_path);

    /// <summary>A backup of bytes that do not get smaller, so that it takes as many chunks as they would.</summary>
    private static async Task<(byte[] File, byte[] Documents)> MakeAsync(int bytes, RSA? recipient = null)
    {
        using var key = BackupPublicKey.Parse(BackupPublicKey.Export(recipient ?? TestKeys.Private));
        var documents = RandomNumberGenerator.GetBytes(bytes);
        var fileKey = RandomNumberGenerator.GetBytes(ChunkCipher.KeyBytes);
        using var file = new MemoryStream();
        var header = new BackupHeader(DateTimeOffset.UnixEpoch, 1, bytes, "1", key.Id);
        var preamble = await BackupPreamble.WriteAsync(file, header, key.Wrap(fileKey), default);
        await BackupPayload.WriteAsync(new MemoryStream(documents), file, fileKey, preamble, long.MaxValue, default);
        return (file.ToArray(), documents);
    }

    private async Task<byte[]> OpenAsync(byte[] file, RSA? key = null)
    {
        await File.WriteAllBytesAsync(_path, file);
        await using var backup = await BackupFile.OpenAsync(_path, key ?? TestKeys.Private, default);
        using var documents = new MemoryStream();
        await backup.ReadAsync(documents, default);
        return documents.ToArray();
    }

    private async Task RefusedAsync(byte[] file, BackupProblem problem = BackupProblem.Damaged) =>
        Assert.Equal(problem, (await Assert.ThrowsAsync<BackupException>(() => OpenAsync(file))).Problem);

    /// <summary>Where each chunk starts, and the end of the file.</summary>
    private static List<int> Chunks(byte[] file)
    {
        var at = 9;
        at += 4 + BinaryPrimitives.ReadInt32LittleEndian(file.AsSpan(at));
        at += 4 + BinaryPrimitives.ReadInt32LittleEndian(file.AsSpan(at));
        var starts = new List<int>();
        while (at < file.Length)
        {
            starts.Add(at);
            at += ChunkCipher.FrameBytes + BinaryPrimitives.ReadInt32LittleEndian(file.AsSpan(at + 1)) + ChunkCipher.TagBytes;
        }

        Assert.Equal(file.Length, at);
        starts.Add(at);
        return starts;
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(65_536)]
    [InlineData(300_000)]
    public async Task An_untouched_file_opens_and_does_not_show_what_is_in_it(int bytes)
    {
        var (file, documents) = await MakeAsync(bytes);

        Assert.Equal(documents, await OpenAsync(file));
        Assert.True(bytes < 32 || file.AsSpan().IndexOf(documents.AsSpan(0, 32)) < 0);
    }

    [Fact]
    public async Task No_single_byte_can_be_changed()
    {
        var (file, _) = await MakeAsync(40);
        for (var i = 0; i < file.Length; i++)
        {
            var changed = file.ToArray();
            changed[i] ^= 1;
            var refused = await Assert.ThrowsAsync<BackupException>(() => OpenAsync(changed));
            Assert.True(refused.Problem is BackupProblem.Damaged or BackupProblem.WrongKey, $"Byte {i}: {refused.Problem}");
        }
    }

    [Fact]
    public async Task It_cannot_be_cut_off_anywhere_or_made_longer()
    {
        var (file, _) = await MakeAsync(40);
        for (var length = 0; length < file.Length; length++)
        {
            await RefusedAsync(file[..length]);
        }

        await RefusedAsync([.. file, 0]);
    }

    [Fact]
    public async Task Chunks_cannot_be_left_out_moved_repeated_or_come_from_another_file()
    {
        var (file, _) = await MakeAsync(300_000);
        var (other, _) = await MakeAsync(300_000);
        var at = Chunks(file);
        var otherAt = Chunks(other);
        Assert.True(at.Count > 5);
        byte[] first = file[at[0]..at[1]], second = file[at[1]..at[2]], start = file[..at[0]], rest = file[at[2]..];

        await RefusedAsync([.. start, .. second, .. first, .. rest]);
        await RefusedAsync([.. start, .. second, .. rest]);
        await RefusedAsync([.. start, .. first, .. rest]);
        await RefusedAsync([.. start, .. first, .. first, .. second, .. rest]);
        await RefusedAsync([.. start, .. other[otherAt[0]..otherAt[1]], .. second, .. rest]);
        await RefusedAsync([.. start, .. first, .. file[at[^2]..]]);

        // Without its end, at the border between two chunks; and with another file's end, or start.
        await RefusedAsync(file[..at[^2]]);
        await RefusedAsync([.. file[..at[^2]], .. other[otherAt[^2]..]]);
        await RefusedAsync([.. other[..otherAt[0]], .. file[at[0]..]]);
    }

    [Fact]
    public void A_chunk_does_not_open_as_another_kind()
    {
        byte[] fileKey = new byte[ChunkCipher.KeyBytes], start = new byte[32], encrypted = new byte[40], tag = new byte[ChunkCipher.TagBytes];
        using var writing = new ChunkCipher(fileKey, start);
        using var reading = new ChunkCipher(fileKey, start);
        writing.Encrypt(ChunkKind.Data, new byte[40], encrypted, tag);

        Assert.Throws<BackupException>(() => reading.Decrypt(ChunkKind.End, encrypted, tag, new byte[40]));
    }

    /// <summary>A nonce that came twice under one key would give away what is in both chunks.</summary>
    [Fact]
    public void The_same_bytes_look_different_in_every_chunk_and_open_only_in_their_place()
    {
        byte[] fileKey = new byte[ChunkCipher.KeyBytes], start = new byte[32], tag = new byte[ChunkCipher.TagBytes];
        byte[] first = new byte[40], second = new byte[40];
        using var writing = new ChunkCipher(fileKey, start);
        using var reading = new ChunkCipher(fileKey, start);
        writing.Encrypt(ChunkKind.Data, new byte[40], first, tag);
        writing.Encrypt(ChunkKind.Data, new byte[40], second, tag);

        Assert.NotEqual(first, second);
        Assert.Throws<BackupException>(() => reading.Decrypt(ChunkKind.Data, second, tag, new byte[40]));
    }

    [Fact]
    public async Task Another_key_does_not_open_it()
    {
        var (file, _) = await MakeAsync(40, TestKeys.Other);

        await RefusedAsync(file, BackupProblem.WrongKey);
    }

    [Fact]
    public async Task Another_key_does_not_open_it_either_when_the_file_claims_to_be_for_that_one()
    {
        var (file, _) = await MakeAsync(40, TestKeys.Other);
        var claimed = Encoding.Latin1.GetString(file)
            .Replace(BackupPublicKey.IdOf(TestKeys.Other), BackupPublicKey.IdOf(TestKeys.Private), StringComparison.Ordinal);

        await RefusedAsync(Encoding.Latin1.GetBytes(claimed));
    }

    /// <summary>Anybody with the public key can make a file that opens, so what is in it is not trusted either.</summary>
    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(5000)]
    public async Task A_well_encrypted_file_with_nonsense_in_it_is_damaged(int bytes)
    {
        using var key = BackupPublicKey.Parse(BackupPublicKey.Export(TestKeys.Private));
        var fileKey = RandomNumberGenerator.GetBytes(ChunkCipher.KeyBytes);
        using var file = new MemoryStream();
        var preamble = await BackupPreamble.WriteAsync(file, new BackupHeader(default, 1, 1, "1", key.Id), key.Wrap(fileKey), default);
        using var cipher = new ChunkCipher(fileKey, preamble.Hash);
        await using var chunks = new ChunkWriteStream(file, cipher, long.MaxValue);
        await chunks.WriteAsync(Enumerable.Repeat((byte)0xFF, bytes).ToArray());
        await chunks.CompleteAsync(new byte[40], default);

        await RefusedAsync(file.ToArray());
    }

    [Fact]
    public async Task Each_file_has_a_key_of_its_own()
    {
        var (one, _) = await MakeAsync(0);
        var (two, _) = await MakeAsync(0);

        Assert.NotEqual(one[Chunks(one)[0]..], two[Chunks(two)[0]..]);
    }

    [Fact]
    public async Task A_file_that_grows_over_the_limit_is_given_up()
    {
        using var file = new MemoryStream();
        var fileKey = new byte[ChunkCipher.KeyBytes];
        var preamble = new BackupPreamble(new BackupHeader(default, 0, 0, "", ""), [], new byte[32]);

        var refused = await Assert.ThrowsAsync<BackupException>(() => BackupPayload.WriteAsync(
            new MemoryStream(RandomNumberGenerator.GetBytes(1_000_000)), file, fileKey, preamble, 500_000, default));

        Assert.Equal(BackupProblem.TooLarge, refused.Problem);
        Assert.InRange(file.Length, 1, 500_000);
    }
}

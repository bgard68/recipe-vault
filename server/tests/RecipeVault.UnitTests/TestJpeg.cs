using System.Buffers.Binary;
using RecipeVault.Domain.Photos;

namespace RecipeVault.Tests;

/// <summary>
/// JPEG files for tests: real ones, all of the same 16x12 picture, and ones put together segment by
/// segment to be wrong in one place. Shared by the three test projects (linked into two of them).
/// </summary>
internal static class TestJpeg
{
    /// <summary>What a canvas of Chromium 161 gives for <c>image/jpeg</c>: baseline, with a JFIF and a colour profile segment.</summary>
    public static byte[] Canvas { get; } = Convert.FromBase64String(
        "/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" +
        "AAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAAB" +
        "KAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgA" +
        "AAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQA" +
        "AAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAYEBQYFBAYG" +
        "BQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgo" +
        "KCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAMABADASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAABwYI/8QAHxAAAQALAAAAAAAAAAAAAAAAAAECAwUUFlJUoaPR/8QA" +
        "FQEBAQAAAAAAAAAAAAAAAAAAAwX/xAAjEQABAgQGAwAAAAAAAAAAAAARARIAAgYUAwQTISIyMVFS/9oADAMBAAIRAxEAPwCGiGVWEirLD4s9qnQaNZEuvclh07b2irNqOLt+rQAP" +
        "awmfx5qqbe8dMhu3YEl3yg8R/9k=");

    /// <summary>Progressive, in ten scans, with an Exif segment that holds a place and an address, and a comment (libjpeg-turbo, through Pillow).</summary>
    public static byte[] Progressive { get; } = Convert.FromBase64String(
        "/9j/4AAQSkZJRgABAQAAAQABAAD/4QByRXhpZgAATU0AKgAAAAgAAgEOAAIAAAANAAAAJoglAAQAAAABAAAANAAAAABIT01FLUFERFJFU1MAAAACAAEAAgAAAAJOAAAAAAIABQAA" +
        "AAMAAABSAAAAAAAAADQAAAABAAAAHgAAAAEAAAAAAAAAAf/+ABBTRUNSRVQtQ09NTUVOVP/bAEMADQkKCwoIDQsKCw4ODQ8TIBUTEhITJxweFyAuKTEwLiktLDM6Sj4zNkY3LC1A" +
        "V0FGTE5SU1IyPlphWlBgSlFST//bAEMBDg4OExETJhUVJk81LTVPT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT//CABEIAAwAEAMBIgAC" +
        "EQEDEQH/xAAWAAEBAQAAAAAAAAAAAAAAAAAFBAb/xAAVAQEBAAAAAAAAAAAAAAAAAAABA//aAAwDAQACEAMQAAABiTI1Mn//xAAYEAACAwAAAAAAAAAAAAAAAAAAAhARE//aAAgB" +
        "AQABBQKzN5//xAAYEQACAwAAAAAAAAAAAAAAAAAAAhQyQf/aAAgBAwEBPwF2lWw//8QAGREAAQUAAAAAAAAAAAAAAAAABAABAhES/9oACAECAQE/AT4MPWV//8QAFhAAAwAAAAAA" +
        "AAAAAAAAAAAAABAx/9oACAEBAAY/AiP/xAAYEAACAwAAAAAAAAAAAAAAAAAAARAR8P/aAAgBAQABPyGhq1P/2gAMAwEAAgADAAAAEFP/xAAaEQABBQEAAAAAAAAAAAAAAABhAAER" +
        "MVGR/9oACAEDAQE/EHIVA9xf/8QAGBEAAgMAAAAAAAAAAAAAAAAAABExQWH/2gAIAQIBAT8QtNucR//EABgQAAIDAAAAAAAAAAAAAAAAAAAQYdHw/9oACAEBAAE/EJTe5//Z");

    /// <summary>One component: grey.</summary>
    public static byte[] Grey { get; } = Convert.FromBase64String(
        "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//wAALCAAMABABAREA" +
        "/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJico" +
        "KSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo" +
        "6erx8vP09fb3+Pn6/9oACAEBAAA/AMXzE9a6f+zL3/nh/wCPr/jXIV6nX//Z");

    /// <summary>A baseline picture that is right in every segment. Its scan holds <paramref name="scanBytes"/> bytes, which no test decodes.</summary>
    public static byte[] Make(int width = 16, int height = 12, int scanBytes = 20, byte seed = 1) => Join(
        Start,
        QuantizationTable(seed),
        Frame(width, height),
        HuffmanTable(),
        Scan(),
        ScanData(scanBytes),
        End);

    /// <summary>A small picture, different for every number from 0 to 254.</summary>
    public static JpegPhoto Photo(int number = 0) => Parse(Make(seed: (byte)(number + 1)));

    public static JpegPhoto Parse(byte[] file) =>
        JpegPhoto.TryParse(file, out var photo, out var error) ? photo : throw new InvalidOperationException(error);

    public static byte[] Start => [0xFF, 0xD8];

    public static byte[] End => [0xFF, 0xD9];

    public static byte[] QuantizationTable(byte seed = 1) => Segment(0xDB, [0, .. Enumerable.Repeat(seed, 64)]);

    public static byte[] HuffmanTable() => Segment(0xC4, [0, 1, .. new byte[15], 7]);

    /// <summary>A frame header (SOF) with as many components as there are <paramref name="ids"/>; 1, 2 and 3 when not given.</summary>
    public static byte[] Frame(int width, int height, byte marker = 0xC0, byte precision = 8, byte[]? ids = null)
    {
        ids ??= [1, 2, 3];
        var content = new byte[6 + (3 * ids.Length)];
        content[0] = precision;
        BinaryPrimitives.WriteUInt16BigEndian(content.AsSpan(1), (ushort)height);
        BinaryPrimitives.WriteUInt16BigEndian(content.AsSpan(3), (ushort)width);
        content[5] = (byte)ids.Length;
        for (var i = 0; i < ids.Length; i++)
        {
            (content[6 + (3 * i)], content[7 + (3 * i)]) = (ids[i], 0x11);
        }

        return Segment(marker, content);
    }

    /// <summary>A scan header (SOS) for the given components.</summary>
    public static byte[] Scan(byte[]? ids = null, byte first = 0, byte last = 63, byte step = 0)
    {
        ids ??= [1, 2, 3];
        return Segment(0xDA, [(byte)ids.Length, .. ids.SelectMany(id => new byte[] { id, 0 }), first, last, step]);
    }

    public static byte[] ScanData(int bytes) => Enumerable.Repeat((byte)0x55, bytes).ToArray();

    /// <summary>A marker, the length of its content plus two, and the content.</summary>
    public static byte[] Segment(byte marker, params byte[] content) =>
        [0xFF, marker, (byte)((content.Length + 2) >> 8), (byte)(content.Length + 2), .. content];

    public static byte[] Join(params byte[][] parts) => parts.SelectMany(p => p).ToArray();
}

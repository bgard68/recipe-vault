using System.Security.Cryptography;
using System.Text;
using RecipeVault.Domain.Photos;
using RecipeVault.Tests;
using Xunit;
using static RecipeVault.Tests.TestJpeg;

namespace RecipeVault.UnitTests;

/// <summary>
/// What is accepted as a picture, what is left out of it, and what is refused: uploads are bytes
/// that anybody can send.
/// </summary>
public sealed class JpegPhotoTests
{
    private static readonly byte[] Html = Encoding.UTF8.GetBytes("<html><script>alert(1)</script></html>");

    /// <summary>Files that are wrong in one place; each would be a good picture without it.</summary>
    private static readonly Dictionary<string, byte[]> Refused = new()
    {
        ["nothing"] = [],
        ["only the start"] = Start,
        ["only start and end"] = Join(Start, End),
        ["HTML"] = Html,
        ["SVG"] = Encoding.UTF8.GetBytes("<svg xmlns=\"http://www.w3.org/2000/svg\" onload=\"alert(1)\"/>"),
        ["PNG"] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52],
        ["GIF"] = Encoding.ASCII.GetBytes("GIF89a\u0001\0\u0001\0"),
        ["HTML before the picture"] = Join(Html, Make()),
        ["HTML after the start"] = Join(Start, Html, Make()[2..]),
        ["HTML between two segments"] = Join(Start, QuantizationTable(), Html, Frame(16, 12), HuffmanTable(), Scan(), ScanData(9), End),
        ["no end marker"] = Make()[..^2],
        ["half an end marker"] = Make()[..^1],
        ["cut off in the scan"] = Make()[..^10],
        ["cut off in a segment"] = Make()[..30],
        ["a segment length of 0"] = Join(Start, [0xFF, 0xE0, 0, 0], Make()[2..]),
        ["a segment length of 1"] = Join(Start, [0xFF, 0xE0, 0, 1], Make()[2..]),
        ["a segment length past the end"] = Join(Start, [0xFF, 0xE0, 0xFF, 0xFF], Make()[2..]),
        ["a table length past the end"] = Join(Start, [0xFF, 0xDB, 0xFF, 0xFF], Make()[2..]),
        ["a marker without its length"] = Join(Start, [0xFF, 0xE0, 0]),
        ["a second start"] = Join(Start, Make()),
        ["a restart outside a scan"] = Join(Start, [0xFF, 0xD0], Make()[2..]),
        ["an unknown segment"] = Join(Start, Segment(0xF0, 1, 2, 3), Make()[2..]),
        ["no width"] = Make(width: 0),
        ["no height"] = Make(height: 0),
        ["no frame"] = Join(Start, QuantizationTable(), HuffmanTable(), Scan(), ScanData(9), End),
        ["no quantization table"] = Join(Start, Frame(16, 12), HuffmanTable(), Scan(), ScanData(9), End),
        ["no Huffman table"] = Join(Start, QuantizationTable(), Frame(16, 12), Scan(), ScanData(9), End),
        ["no scan"] = Join(Start, QuantizationTable(), Frame(16, 12), HuffmanTable(), End),
        ["a scan without data"] = Make(scanBytes: 0),
        ["two frames"] = Join(Start, QuantizationTable(), Frame(16, 12), Frame(16, 12), HuffmanTable(), Scan(), ScanData(9), End),
        ["a scan before its frame"] = Join(Start, QuantizationTable(), HuffmanTable(), Scan(), ScanData(9), Frame(16, 12), End),
        ["lossless"] = WithFrame(Frame(16, 12, marker: 0xC3)),
        ["hierarchical"] = WithFrame(Frame(16, 12, marker: 0xC5)),
        ["arithmetic coding"] = WithFrame(Frame(16, 12, marker: 0xC9)),
        ["12 bits a sample"] = WithFrame(Frame(16, 12, marker: 0xC1, precision: 12)),
        ["two components"] = WithFrame(Frame(16, 12, ids: [1, 2])),
        ["four components"] = WithFrame(Frame(16, 12, ids: [1, 2, 3, 4])),
        ["a component twice"] = WithFrame(Frame(16, 12, ids: [1, 1, 3])),
        ["a frame longer than its components"] = WithFrame(Segment(0xC0, [.. Frame(16, 12)[4..], 0])),
        ["components named RGB"] = Join(
            Start, QuantizationTable(), Frame(16, 12, ids: [82, 71, 66]), HuffmanTable(), Scan([82, 71, 66]), ScanData(9), End),
        ["Adobe RGB"] = Join(Start, Adobe(transform: 0), Make()[2..]),
        ["a scan of an unknown component"] = WithScan(Scan([9])),
        ["a scan of a component twice"] = WithScan(Scan([1, 1])),
        ["a scan of more components than the frame"] = WithScan(Scan([1, 2, 3, 4])),
        ["a scan past the last coefficient"] = WithScan(Scan(last: 64)),
        ["a scan longer than it says"] = WithScan(Segment(0xDA, 3, 1, 0, 2, 0, 3, 0, 0, 0, 63, 0)),
        ["a short quantization table"] = Join(Start, Segment(0xDB, new byte[64]), Make()[2..]),
        ["an empty quantization table"] = Join(Start, Segment(0xDB), Make()[2..]),
        ["a fifth quantization table"] = Join(Start, Segment(0xDB, [4, .. new byte[64]]), Make()[2..]),
        ["a short Huffman table"] = Join(Start, Segment(0xC4, [0, 9, .. new byte[15], 7]), Make()[2..]),
        ["an empty Huffman table"] = Join(Start, Segment(0xC4), Make()[2..]),
        ["a long restart interval"] = Join(Start, Segment(0xDD, 0, 1, 2), Make()[2..]),
        ["the end marker in the place of the start"] = Join(End, Make()[2..]),
        ["a marker without its first byte"] = WithTable(QuantizationTable()[1..]),
        ["nothing after the first byte of a marker"] = Join(Start, [0xFF, 0xFF]),
        ["a frame shorter than its header"] = WithFrame(Segment(0xC0, 8, 0, 12, 0, 16)),
        ["a frame shorter than its components"] = WithFrame(Segment(0xC0, 8, 0, 12, 0, 16, 1, 1, 0x11)),
        ["no horizontal sampling"] = WithFrame(GreyFrame(sampling: 0x01)),
        ["no vertical sampling"] = WithFrame(GreyFrame(sampling: 0x10)),
        ["horizontal sampling over 4"] = WithFrame(GreyFrame(sampling: 0x51)),
        ["vertical sampling over 4"] = WithFrame(GreyFrame(sampling: 0x15)),
        ["a frame that names a fifth quantization table"] = WithFrame(GreyFrame(table: 4)),
        ["a quantization table of 3 bytes a value"] = WithTable(Segment(0xDB, [0x20, .. new byte[3 * 64]])),
        ["a Huffman table shorter than its header"] = WithTable(Segment(0xC4, 0, 1)),
        ["a Huffman table of a third class"] = WithTable(HuffmanTableOf(0x20, 1)),
        ["a fifth Huffman table"] = WithTable(HuffmanTableOf(0x04, 1)),
        ["a Huffman table without values"] = WithTable(HuffmanTableOf(0x00, 0)),
        ["a Huffman table of 257 values"] = WithTable(HuffmanTableOf(0x00, 255, 2)),
        ["a scan without a header"] = WithScan(Segment(0xDA)),
        ["a scan of no components"] = WithScan(Scan([])),
        ["a scan shorter than its components"] = WithScan(Segment(0xDA, 3, 1, 0, 2, 0, 3, 0x13, 0)),
        ["a scan of components in another order"] = WithScan(Scan([3, 1])),
        ["a scan that names a fifth DC table"] = WithScan(GreyScan(tables: 0x40)),
        ["a scan that names a fifth AC table"] = WithScan(GreyScan(tables: 0x04)),
        ["a scan whose first coefficient is after its last"] = WithScan(Scan([1], first: 6, last: 5)),
        ["a scan with an earlier precision step over 13"] = WithScan(Scan([1], step: 0xE0)),
        ["a scan with a precision step over 13"] = WithScan(Scan([1], step: 0x0E)),
    };

    public static TheoryData<string> RefusedFiles => [.. Refused.Keys];

    private static byte[] WithFrame(byte[] frame) =>
        Join(Start, QuantizationTable(), frame, HuffmanTable(), Scan([1]), ScanData(9), End);

    private static byte[] WithScan(byte[] scan) =>
        Join(Start, QuantizationTable(), Frame(16, 12), HuffmanTable(), scan, ScanData(9), End);

    /// <summary>A good picture with one more table in front.</summary>
    private static byte[] WithTable(byte[] table) => Join(Start, table, Make()[2..]);

    /// <summary>A frame of one component: its sampling, horizontal and vertical in four bits each, and its quantization table.</summary>
    private static byte[] GreyFrame(byte sampling = 0x11, byte table = 0) =>
        Segment(0xC0, 8, 0, 12, 0, 16, 1, 1, sampling, table);

    /// <summary>A scan of one component with its Huffman tables, DC and AC in four bits each.</summary>
    private static byte[] GreyScan(byte tables) => Segment(0xDA, 1, 1, tables, 0, 63, 0);

    /// <summary>A Huffman table with its class and number, two of its 16 counts, and as many values as they say.</summary>
    private static byte[] HuffmanTableOf(byte classAndNumber, byte first, byte second = 0) =>
        Segment(0xC4, [classAndNumber, first, second, .. new byte[14], .. new byte[first + second]]);

    private static byte[] Adobe(byte transform) =>
        Segment(0xEE, [.. "Adobe"u8, 0, 100, 0, 0, 0, 0, transform]);

    /// <summary>A good picture with as many scans of one byte as asked for.</summary>
    private static byte[] WithScans(int count) =>
        Join([Start, QuantizationTable(), Frame(16, 12, marker: 0xC2), HuffmanTable(),
            .. Enumerable.Repeat(Join(Scan([1]), ScanData(1)), count), End]);

    private static byte[] Clean(byte[] file) => Parse(file).Bytes.ToArray();

    private static string? ErrorOf(byte[] file)
    {
        var accepted = JpegPhoto.TryParse(file, out var photo, out var error);
        Assert.Equal(accepted, photo is not null);
        Assert.Equal(accepted, error is null);
        return error;
    }

    [Theory]
    [MemberData(nameof(RefusedFiles))]
    public void A_file_that_is_not_a_whole_plain_JPEG_is_refused(string name) =>
        Assert.Equal(JpegPhoto.InvalidMessage, ErrorOf(Refused[name]));

    /// <summary>The files above are wrong only where they say: what they are made from is accepted.</summary>
    [Fact]
    public void What_the_refused_files_are_made_from_is_accepted()
    {
        Assert.Null(ErrorOf(Make()));
        Assert.Null(ErrorOf(WithFrame(Frame(16, 12))));
        Assert.Null(ErrorOf(WithFrame(Frame(16, 12, marker: 0xC1))));
        Assert.Null(ErrorOf(WithFrame(Frame(16, 12, ids: [1]))));
        Assert.Null(ErrorOf(WithScan(Scan([1, 3]))));
        Assert.Null(ErrorOf(Join(Start, Adobe(transform: 1), Make()[2..])));
        Assert.Null(ErrorOf(Join(Start, Segment(0xDD, 0, 1), Make()[2..])));
    }

    /// <summary>The largest values allowed where the files above go one over, and an Adobe segment too short to say RGB.</summary>
    [Fact]
    public void Values_at_their_limits_are_accepted()
    {
        Assert.Null(ErrorOf(WithFrame(GreyFrame(sampling: 0x44, table: 3))));
        Assert.Null(ErrorOf(WithTable(Segment(0xDB, [0x13, .. new byte[2 * 64]]))));
        Assert.Null(ErrorOf(WithTable(HuffmanTableOf(0x13, 255, 1))));
        Assert.Null(ErrorOf(WithScan(GreyScan(tables: 0x33))));
        Assert.Null(ErrorOf(WithScan(Scan([1], first: 63, last: 63, step: 0xDD))));
        Assert.Null(ErrorOf(WithTable(Segment(0xEE, [.. "Adobe"u8]))));
    }

    /// <summary>Only the two segments in front go (JFIF and colour profile): the rest is copied byte for byte.</summary>
    [Fact]
    public void A_canvas_picture_keeps_everything_but_its_application_segments() =>
        Assert.Equal(Join(Start, Canvas[(2 + 18 + 474)..]), Clean(Canvas));

    /// <summary>All ten scans stay, with their tables; the JFIF, Exif and comment segments in front go.</summary>
    [Fact]
    public void A_progressive_picture_keeps_all_its_scans() =>
        Assert.Equal(Join(Start, Progressive[(2 + 18 + 116 + 18)..]), Clean(Progressive));

    [Fact]
    public void A_grey_picture_is_accepted() => Assert.Equal(Join(Start, Grey[(2 + 18)..]), Clean(Grey));

    [Fact]
    public void The_place_and_the_comment_a_camera_wrote_are_gone()
    {
        Assert.Contains("HOME-ADDRESS", Encoding.Latin1.GetString(Progressive), StringComparison.Ordinal);
        var clean = Encoding.Latin1.GetString(Clean(Progressive));

        foreach (var secret in new[] { "HOME-ADDRESS", "SECRET-COMMENT", "Exif", "JFIF" })
        {
            Assert.DoesNotContain(secret, clean, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void Every_application_segment_and_comment_is_dropped_wherever_it_stands()
    {
        var hidden = Enumerable.Range(0xE0, 16).Append(0xFE).Select(m => Segment((byte)m, Html)).ToArray();
        var file = Join(
            Start, Join(hidden), QuantizationTable(), Join(hidden), Frame(16, 12), HuffmanTable(), Scan(), ScanData(20), Join(hidden), End);

        Assert.Equal(Make(), Clean(file));
    }

    [Fact]
    public void What_follows_the_end_is_dropped()
    {
        Assert.Equal(Make(), Clean(Join(Make(), Html)));
        Assert.Equal(Make(), Clean(Join(Make(), Make(seed: 9))));
    }

    [Fact]
    public void Extra_fill_bytes_before_a_marker_are_dropped() =>
        Assert.Equal(Make(), Clean(Join(Start, [0xFF, 0xFF], Make()[2..])));

    [Fact]
    public void Stuffed_bytes_and_restart_markers_belong_to_the_scan()
    {
        var file = Join(
            Start, QuantizationTable(), Frame(16, 12), HuffmanTable(), Segment(0xDD, 0, 1), Scan(),
            [0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD0, 0x56, 0xFF, 0xD7, 0x78], End);

        Assert.Equal(file, Clean(file));
    }

    [Theory]
    [InlineData(960, 960, true)]
    [InlineData(961, 960, false)]
    [InlineData(960, 961, false)]
    [InlineData(65_535, 65_535, false)]
    public void A_side_has_at_most_960_pixels(int width, int height, bool accepted) =>
        Assert.Equal(accepted ? null : "The picture is larger than 960 pixels on a side.", ErrorOf(Make(width, height)));

    [Fact]
    public void A_file_has_at_most_100_000_bytes()
    {
        var rest = Make(scanBytes: 1).Length - 1;

        Assert.Equal(100_000, Parse(Make(scanBytes: 100_000 - rest)).Bytes.Length);
        Assert.Equal(JpegPhoto.InvalidMessage, ErrorOf(Make(scanBytes: 100_001 - rest)));
    }

    [Fact]
    public void A_picture_has_at_most_64_scans()
    {
        Assert.Null(ErrorOf(WithScans(64)));
        Assert.Equal(JpegPhoto.InvalidMessage, ErrorOf(WithScans(65)));
    }

    /// <summary>A real picture cut off at any place, or with any byte changed, is refused or stored: never an exception.</summary>
    [Fact]
    public void Damage_anywhere_never_throws()
    {
        foreach (var file in new[] { Canvas, Progressive, Grey })
        {
            for (var i = 0; i < file.Length; i++)
            {
                Assert.NotNull(ErrorOf(file[..i]));
                foreach (var value in new byte[] { 0x00, 0x01, 0x7F, 0xD8, 0xFF })
                {
                    var damaged = file.ToArray();
                    damaged[i] = value;
                    if (JpegPhoto.TryParse(damaged, out var photo, out _))
                    {
                        // What was accepted is clean, so a second pass changes nothing.
                        Assert.Equal(photo.Hash, Parse(photo.Bytes.ToArray()).Hash);
                    }
                }
            }
        }
    }

    [Fact]
    public void The_hash_is_the_start_of_the_SHA_256_of_the_clean_file()
    {
        var photo = Parse(Canvas);

        Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(photo.Bytes.Span))[..16], photo.Hash);
        Assert.Matches("^[0-9a-f]{16}$", photo.Hash);
        Assert.Equal(photo.Hash, Parse(Join(Canvas, Html)).Hash);
        Assert.NotEqual(photo.Hash, Parse(Progressive).Hash);
    }
}

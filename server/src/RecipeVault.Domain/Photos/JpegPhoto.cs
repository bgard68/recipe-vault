using System.Buffers.Binary;
using System.Diagnostics.CodeAnalysis;
using System.Security.Cryptography;

namespace RecipeVault.Domain.Photos;

/// <summary>
/// A user's own picture for a recipe: a JPEG that holds the picture and nothing else. Made only by
/// <see cref="TryParse"/>, from bytes that anybody may have sent.
/// <para>
/// The parser walks the file segment by segment and copies the ones a decoder needs (tables, frame,
/// scans). Left out are the comments, the APPn segments, which is where a camera writes the place the
/// picture was taken, and everything after the end marker, so nothing can be hidden in a picture. It
/// decodes no pixels: a damaged picture with a sound structure is stored, and shows as damaged.
/// </para>
/// <para>
/// No APPn segment is needed for the right colours. A decoder takes one component for grey, and three
/// for YCbCr unless an Adobe segment (APP14) says RGB or the components are named R, G and B; those
/// two, and pictures of four components (CMYK), would change colour here and are refused. The
/// canvases of the browsers write neither.
/// </para>
/// </summary>
public sealed class JpegPhoto
{
    /// <summary>Largest file accepted. The web app shrinks a picture to fit before it sends it.</summary>
    public const int MaxBytes = 100_000;

    /// <summary>Longest side accepted, in pixels.</summary>
    public const int MaxSide = 960;

    /// <summary>How much of the SHA-256 names a picture: 64 bits, as 16 characters.</summary>
    public const int HashLength = 16;

    /// <summary>
    /// Every scan of a progressive picture makes a decoder go over all of it again, and thousands of
    /// empty ones fit in the size limit. Encoders write about ten.
    /// </summary>
    public const int MaxScans = 64;

    public const string InvalidMessage = "This is not a JPEG picture that can be used.";

    public static readonly string TooLargeMessage = $"The picture is larger than {MaxSide} pixels on a side.";

    private JpegPhoto(byte[] bytes)
    {
        Bytes = bytes;
        Hash = Convert.ToHexStringLower(SHA256.HashData(bytes))[..HashLength];
    }

    /// <summary>The clean file.</summary>
    public ReadOnlyMemory<byte> Bytes { get; }

    /// <summary>Names exactly this picture: the start of the SHA-256 of <see cref="Bytes"/>, in lowercase hex.</summary>
    public string Hash { get; }

    /// <summary>The clean picture, or false and why it was refused: a fixed text, fit to show.</summary>
    public static bool TryParse(
        ReadOnlySpan<byte> file,
        [NotNullWhen(true)] out JpegPhoto? photo,
        [NotNullWhen(false)] out string? error)
    {
        photo = null;
        error = InvalidMessage;
        if (file.Length > MaxBytes)
        {
            return false;
        }

        // The copy is never longer than the file, whatever lengths the file claims.
        var parser = new Parser(file, new byte[file.Length]);
        if (!parser.Run())
        {
            return false;
        }

        if (parser.Width > MaxSide || parser.Height > MaxSide)
        {
            error = TooLargeMessage;
            return false;
        }

        error = null;
        photo = new JpegPhoto(parser.Clean.ToArray());
        return true;
    }

    private static class Marker
    {
        public const byte BaselineFrame = 0xC0;
        public const byte ExtendedFrame = 0xC1;
        public const byte ProgressiveFrame = 0xC2;
        public const byte HuffmanTables = 0xC4;
        public const byte FirstRestart = 0xD0;
        public const byte LastRestart = 0xD7;
        public const byte Start = 0xD8;
        public const byte End = 0xD9;
        public const byte Scan = 0xDA;
        public const byte QuantizationTables = 0xDB;
        public const byte RestartInterval = 0xDD;
        public const byte FirstApplication = 0xE0;
        public const byte Adobe = 0xEE;
        public const byte LastApplication = 0xEF;
        public const byte Comment = 0xFE;
    }

    /// <summary>
    /// One pass over the file. A segment's length is checked against what is left of the file before
    /// anything is read from it (<see cref="TryReadSegment"/>), and nothing is allocated by it.
    /// </summary>
    private ref struct Parser(ReadOnlySpan<byte> file, Span<byte> output)
    {
        private const int BlockSize = 64;

        private readonly ReadOnlySpan<byte> _file = file;
        private readonly Span<byte> _output = output;
        private int _at;
        private int _written;
        private ReadOnlySpan<byte> _componentIds;
        private int _tables;
        private int _scans;
        private bool _hasHuffmanTable;

        public int Width { get; private set; }

        public int Height { get; private set; }

        public readonly ReadOnlySpan<byte> Clean => _output[.._written];

        /// <summary>Whether the file is a whole picture of a kind that is accepted.</summary>
        public bool Run()
        {
            if (!TryReadMarker(out var first) || first != Marker.Start)
            {
                return false;
            }

            WriteMarker(Marker.Start);
            while (TryReadMarker(out var marker))
            {
                if (marker == Marker.End)
                {
                    WriteMarker(Marker.End);
                    return _scans > 0;
                }

                // What follows can only be a segment: the markers without one (a second start, a
                // restart outside a scan) have no place here.
                if (!TryReadSegment(out var content) || !Accept(marker, content))
                {
                    return false;
                }
            }

            // The file ended before its end marker: cut off.
            return false;
        }

        /// <summary>Checks a segment and copies it if a decoder needs it. False for one that is not allowed.</summary>
        private bool Accept(byte marker, ReadOnlySpan<byte> content)
        {
            switch (marker)
            {
                case Marker.Adobe when IsAdobeRgb(content):
                    return false;

                case >= Marker.FirstApplication and <= Marker.LastApplication:
                case Marker.Comment:
                    return true;

                case Marker.QuantizationTables when AreQuantizationTables(content):
                case Marker.HuffmanTables when AreHuffmanTables(content):
                case Marker.RestartInterval when content.Length == 2:
                case Marker.BaselineFrame or Marker.ExtendedFrame or Marker.ProgressiveFrame when IsFrame(content):
                    WriteSegment(marker, content);
                    return true;

                case Marker.Scan when IsScan(content):
                    WriteSegment(marker, content);
                    return CopyScanData();

                // Not allowed, or not what its marker says. Lossless, hierarchical and arithmetic-coded
                // pictures end here: no browser shows them.
                default:
                    return false;
            }
        }

        /// <summary>"Adobe", three numbers of two bytes, then the colour transform: 0 means no YCbCr, so RGB.</summary>
        private static bool IsAdobeRgb(ReadOnlySpan<byte> content) =>
            content.Length >= 12 && content.StartsWith("Adobe"u8) && content[11] == 0;

        /// <summary>One or more of: precision and number (0 to 3) in one byte, then 64 values of one or two bytes.</summary>
        private bool AreQuantizationTables(ReadOnlySpan<byte> content)
        {
            if (content.IsEmpty)
            {
                return false;
            }

            while (!content.IsEmpty)
            {
                var (precision, number) = (content[0] >> 4, content[0] & 0x0F);
                var length = 1 + (BlockSize * (precision + 1));
                if (precision > 1 || number > 3 || content.Length < length)
                {
                    return false;
                }

                _tables |= 1 << number;
                content = content[length..];
            }

            return true;
        }

        /// <summary>One or more of: class and number in one byte, 16 counts, then as many values as the counts add up to.</summary>
        private bool AreHuffmanTables(ReadOnlySpan<byte> content)
        {
            const int HeaderLength = 1 + 16;
            if (content.IsEmpty)
            {
                return false;
            }

            while (!content.IsEmpty)
            {
                if (content.Length < HeaderLength || content[0] >> 4 > 1 || (content[0] & 0x0F) > 3)
                {
                    return false;
                }

                var values = 0;
                foreach (var count in content[1..HeaderLength])
                {
                    values += count;
                }

                if (values is 0 or > 256 || content.Length < HeaderLength + values)
                {
                    return false;
                }

                content = content[(HeaderLength + values)..];
            }

            _hasHuffmanTable = true;
            return true;
        }

        /// <summary>
        /// Precision, height, width and the components, three bytes each: id, sampling, quantization
        /// table. A height of 0 ("the scan will tell") is refused like a width of 0.
        /// </summary>
        private bool IsFrame(ReadOnlySpan<byte> content)
        {
            const int HeaderLength = 6;
            if (Width != 0 || content.Length < HeaderLength || content[0] != 8)
            {
                return false;
            }

            Height = BinaryPrimitives.ReadUInt16BigEndian(content[1..]);
            Width = BinaryPrimitives.ReadUInt16BigEndian(content[3..]);
            var count = content[5];
            if (Height == 0 || Width == 0 || count is not (1 or 3) || content.Length != HeaderLength + (3 * count))
            {
                return false;
            }

            var ids = new byte[count];
            for (var i = 0; i < count; i++)
            {
                var component = content.Slice(HeaderLength + (3 * i), 3);
                var (horizontal, vertical) = (component[1] >> 4, component[1] & 0x0F);
                if (ids.AsSpan(0, i).Contains(component[0]) || horizontal is 0 or > 4 || vertical is 0 or > 4 || component[2] > 3)
                {
                    return false;
                }

                ids[i] = component[0];
            }

            _componentIds = ids;
            return !_componentIds.SequenceEqual("RGB"u8);
        }

        /// <summary>
        /// The components of this scan, two bytes each (id, Huffman tables), then the range of
        /// coefficients and the precision step. The tables must have come before it.
        /// </summary>
        private readonly bool IsScan(ReadOnlySpan<byte> content)
        {
            if (_componentIds.IsEmpty || _tables == 0 || !_hasHuffmanTable || _scans == MaxScans || content.IsEmpty)
            {
                return false;
            }

            var count = content[0];
            if (count == 0 || count > _componentIds.Length || content.Length != 1 + (2 * count) + 3)
            {
                return false;
            }

            var previous = -1;
            for (var i = 0; i < count; i++)
            {
                // In the order of the frame, as the standard has it, so none can come twice.
                var place = _componentIds.IndexOf(content[1 + (2 * i)]);
                var tables = content[2 + (2 * i)];
                if (place <= previous || tables >> 4 > 3 || (tables & 0x0F) > 3)
                {
                    return false;
                }

                previous = place;
            }

            var (first, last, step) = (content[^3], content[^2], content[^1]);
            return first <= last && last < BlockSize && step >> 4 <= 13 && (step & 0x0F) <= 13;
        }

        /// <summary>
        /// Copies the compressed data after a scan's header, up to the next marker, which stays to be
        /// read. A 0xFF in the data is followed by a 0; restart markers belong to it. False when the
        /// file ends in it, or when there is none.
        /// </summary>
        private bool CopyScanData()
        {
            var start = _at;
            while (true)
            {
                var next = _file[_at..].IndexOf((byte)0xFF);
                if (next < 0 || _at + next + 1 >= _file.Length)
                {
                    return false;
                }

                var following = _file[_at + next + 1];
                if (following is not (0 or (>= Marker.FirstRestart and <= Marker.LastRestart)))
                {
                    _at += next;
                    break;
                }

                _at += next + 2;
            }

            _scans++;
            Write(_file[start.._at]);
            return _at > start;
        }

        /// <summary>0xFF, as often as the writer liked, and the marker's own byte.</summary>
        private bool TryReadMarker(out byte marker)
        {
            marker = 0;
            if (_at >= _file.Length || _file[_at] != 0xFF)
            {
                return false;
            }

            while (_at < _file.Length && _file[_at] == 0xFF)
            {
                _at++;
            }

            if (_at == _file.Length)
            {
                return false;
            }

            marker = _file[_at++];
            return true;
        }

        /// <summary>The length counts its own two bytes. False when it is shorter than that, or longer than the file.</summary>
        private bool TryReadSegment(out ReadOnlySpan<byte> content)
        {
            content = default;
            if (_file.Length - _at < 2)
            {
                return false;
            }

            var length = BinaryPrimitives.ReadUInt16BigEndian(_file[_at..]);
            if (length < 2 || length > _file.Length - _at)
            {
                return false;
            }

            content = _file.Slice(_at + 2, length - 2);
            _at += length;
            return true;
        }

        private void WriteMarker(byte marker) => Write([0xFF, marker]);

        private void WriteSegment(byte marker, ReadOnlySpan<byte> content)
        {
            WriteMarker(marker);
            Span<byte> length = stackalloc byte[2];
            BinaryPrimitives.WriteUInt16BigEndian(length, (ushort)(content.Length + 2));
            Write(length);
            Write(content);
        }

        private void Write(scoped ReadOnlySpan<byte> bytes)
        {
            bytes.CopyTo(_output[_written..]);
            _written += bytes.Length;
        }
    }
}

using System.Buffers;
using System.Text;
using System.Text.Json;

namespace RecipeVault.DataCopy;

/// <summary>
/// Takes fields out of a stored document and adds some. Everything else stays, also the fields the app does not
/// know, in their order and with each number as it is written. Texts are escaped as the app's own serializer
/// does it (<see cref="Infrastructure.RecipeJson"/>), whichever way the database returned them.
/// </summary>
internal static class StoredJson
{
    public const string Picture = "data";
    public const string Ttl = "ttl";

    /// <summary>What Cosmos DB adds to every document it returns (StoredShape.SystemProperties).</summary>
    private static readonly HashSet<string> SystemFields =
        new(StringComparer.Ordinal) { "_rid", "_self", "_etag", "_attachments", "_ts" };

    /// <summary>The content alone: without the fields that belong to a database, and without the picture of a kind that has one.</summary>
    public static string ContentOf(JsonElement document, DocumentKind kind) =>
        Encoding.UTF8.GetString(Write(
            document,
            name => SystemFields.Contains(name) || name == Ttl || (kind.HasPicture && name == Picture),
            add: null));

    /// <summary>The content with fields after it, which it must not have itself.</summary>
    public static byte[] With(string content, Action<Utf8JsonWriter> add)
    {
        using var document = JsonDocument.Parse(content);
        return Write(document.RootElement, leaveOut: _ => false, add);
    }

    public static string? TextOf(JsonElement document, string name) =>
        document.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    /// <summary>
    /// What reading a document throws when it is damaged: no JSON, half a surrogate pair in a text, base64
    /// that is none, a value of another type. None of their messages may be shown, because they can quote it.
    /// </summary>
    public static bool IsDamage(Exception error) => error is JsonException or InvalidOperationException or FormatException;

    private static byte[] Write(JsonElement document, Func<string, bool> leaveOut, Action<Utf8JsonWriter>? add)
    {
        var buffer = new ArrayBufferWriter<byte>();
        using (var writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();
            foreach (var property in document.EnumerateObject().Where(property => !leaveOut(property.Name)))
            {
                property.WriteTo(writer);
            }

            add?.Invoke(writer);
            writer.WriteEndObject();
        }

        return buffer.WrittenSpan.ToArray();
    }
}

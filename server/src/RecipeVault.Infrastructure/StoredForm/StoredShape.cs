using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization.Metadata;

namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>
/// Which fields this version knows in a stored type, down into its objects and rows. Taken from the
/// type itself, so a field added to it is known here without another list to keep up.
/// </summary>
internal sealed class StoredShape
{
    private const string RowId = "id";

    /// <summary>What Cosmos DB adds to every document it returns. Not the app's fields, so never sent back or counted.</summary>
    private static readonly HashSet<string> SystemProperties =
        new(StringComparer.Ordinal) { "_rid", "_self", "_etag", "_attachments", "_ts" };

    private static readonly ConcurrentDictionary<Type, StoredShape> Shapes = new();

    /// <summary>By name without case, as the serializer matches them (<see cref="RecipeJson.Options"/>).</summary>
    private readonly Dictionary<string, Field> _fields;

    private StoredShape(Dictionary<string, Field> fields) => _fields = fields;

    public static StoredShape Of(Type type) => Shapes.GetOrAdd(type, Create);

    /// <summary><paramref name="stored"/> with the default of every field that is missing or null and has one.</summary>
    public JsonElement Complete(JsonElement stored) =>
        IsComplete(stored) ? stored : JsonSerializer.SerializeToElement(Fill(stored));

    /// <summary>Whether <paramref name="stored"/>, or an object or row in it, holds a field this version does not know.</summary>
    public bool HasUnknown(JsonElement stored) =>
        stored.ValueKind == JsonValueKind.Object
        && stored.EnumerateObject().Any(property => _fields.TryGetValue(property.Name, out var field)
            ? field.Shape is { } shape && Objects(property.Value).Any(shape.HasUnknown)
            : !SystemProperties.Contains(property.Name));

    /// <summary>
    /// Copies the fields this version does not know from <paramref name="stored"/> to
    /// <paramref name="updated"/>. A row keeps its own wherever it now is, found by its id; those of a
    /// row that is no longer there go with it. A known field that is gone from
    /// <paramref name="updated"/> was removed on purpose and stays gone.
    /// </summary>
    public void KeepUnknown(JsonElement stored, JsonObject updated)
    {
        foreach (var property in stored.EnumerateObject())
        {
            if (!_fields.TryGetValue(property.Name, out var field))
            {
                if (!SystemProperties.Contains(property.Name))
                {
                    updated[property.Name] = ToNode(property.Value);
                }
            }
            else if (field.Shape is { } shape)
            {
                if (property.Value.ValueKind == JsonValueKind.Object && updated[field.Name] is JsonObject child)
                {
                    shape.KeepUnknown(property.Value, child);
                }
                else if (property.Value.ValueKind == JsonValueKind.Array && updated[field.Name] is JsonArray rows)
                {
                    shape.KeepUnknownInRows(property.Value, rows);
                }
            }
        }
    }

    /// <summary>
    /// Rows with the same id, and those without one, are matched in their order. Nothing tells them
    /// apart, so when the first of two is removed, the second gets the first one's unknown fields.
    /// </summary>
    private void KeepUnknownInRows(JsonElement stored, JsonArray updated)
    {
        // Rows without unknown fields too: they take their turn, or the next row's would go to them.
        var sources = stored.EnumerateArray().Where(row => row.ValueKind == JsonValueKind.Object)
            .GroupBy(RowIdOf, StringComparer.Ordinal)
            .ToDictionary(rows => rows.Key, rows => new Queue<JsonElement>(rows), StringComparer.Ordinal);
        foreach (var row in updated.OfType<JsonObject>())
        {
            if (sources.TryGetValue((string?)row[RowId] ?? "", out var rows) && rows.TryDequeue(out var source))
            {
                KeepUnknown(source, row);
            }
        }
    }

    private static string RowIdOf(JsonElement row) =>
        row.TryGetProperty(RowId, out var id) && id.ValueKind == JsonValueKind.String ? id.GetString()! : "";

    /// <summary>The usual case, checked without building anything: every field with a default is there.</summary>
    private bool IsComplete(JsonElement stored) =>
        stored.ValueKind != JsonValueKind.Object // Not a document at all: reading it fails, as it should.
        || _fields.Values.All(field => stored.TryGetProperty(field.Name, out var value) && value.ValueKind != JsonValueKind.Null
            ? field.Shape is not { } shape || Objects(value).All(shape.IsComplete)
            : field.Default is null);

    private JsonNode? Fill(JsonElement stored)
    {
        if (stored.ValueKind != JsonValueKind.Object)
        {
            return ToNode(stored);
        }

        // Only what this version reads: the rest is kept from the document itself (KeepUnknown).
        var filled = new JsonObject();
        foreach (var property in stored.EnumerateObject())
        {
            if (property.Value.ValueKind != JsonValueKind.Null && _fields.TryGetValue(property.Name, out var field))
            {
                filled[field.Name] = field.Shape is not { } shape ? ToNode(property.Value)
                    : property.Value.ValueKind == JsonValueKind.Array ? new JsonArray(property.Value.EnumerateArray().Select(shape.Fill).ToArray())
                    : shape.Fill(property.Value);
            }
        }

        foreach (var field in _fields.Values.Where(f => f.Default is not null && !filled.ContainsKey(f.Name)))
        {
            filled[field.Name] = ToNode(field.Default!.Value);
        }

        return filled;
    }

    private static IEnumerable<JsonElement> Objects(JsonElement value) =>
        value.ValueKind == JsonValueKind.Array ? value.EnumerateArray() : [value];

    private static JsonNode? ToNode(JsonElement value) => JsonSerializer.SerializeToNode(value);

    private static StoredShape Create(Type type)
    {
        var defaults = StoredDefaults.Of(type) is { } blank ? JsonSerializer.SerializeToElement(blank, type, RecipeJson.Options) : (JsonElement?)null;
        var fields = new Dictionary<string, Field>(StringComparer.OrdinalIgnoreCase);
        foreach (var property in RecipeJson.Options.GetTypeInfo(type).Properties)
        {
            var info = RecipeJson.Options.GetTypeInfo(property.PropertyType);
            var inner = info.Kind == JsonTypeInfoKind.Enumerable ? info.ElementType! : property.PropertyType;
            fields[property.Name] = new Field(
                property.Name,
                defaults is { } values && values.TryGetProperty(property.Name, out var value) ? value : null,
                RecipeJson.Options.GetTypeInfo(inner).Kind == JsonTypeInfoKind.Object ? Of(inner) : null);
        }

        return new StoredShape(fields);
    }

    /// <summary>
    /// A known field: the default it reads with when it is missing (null: it may be), and the shape of
    /// the object or rows it holds (null: a plain value).
    /// </summary>
    private sealed record Field(string Name, JsonElement? Default, StoredShape? Shape);
}

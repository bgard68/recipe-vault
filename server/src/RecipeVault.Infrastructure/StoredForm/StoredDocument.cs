using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace RecipeVault.Infrastructure.StoredForm;

/// <summary>
/// A stored document, or a row of a local file: what this version knows of it, and the fields it
/// does not know, which a newer version of the app wrote. Saving <see cref="WithValue"/> keeps those
/// fields, so going back to this version loses nothing the newer one stored; saving a new
/// <see cref="StoredDocument{T}"/> drops them. A document that lacks a field, because an older version
/// wrote it, gets that field's default (<see cref="StoredDefaults"/>).
/// <para>
/// The unknown fields stay in here: the API answers with <see cref="Value"/>, whose type has no place
/// for them, so none reaches a client, and none can come from one.
/// </para>
/// </summary>
[JsonConverter(typeof(StoredDocumentConverter))]
internal sealed class StoredDocument<T>
    where T : class
{
    private static readonly StoredShape Shape = StoredShape.Of(typeof(T));

    /// <summary>The document as it was read; null when it held nothing but what <see cref="Value"/> holds.</summary>
    private readonly JsonElement? _source;

    public StoredDocument(T value)
        : this(value, null)
    {
    }

    private StoredDocument(T value, JsonElement? source)
    {
        Value = value;
        _source = source;
    }

    public T Value { get; }

    /// <summary>How much larger the unknown fields make the document, in bytes of the JSON sent to the store.</summary>
    public long UnknownBytes => _source is null
        ? 0
        : JsonSerializer.SerializeToUtf8Bytes(this, RecipeJson.Options).Length - JsonSerializer.SerializeToUtf8Bytes(Value, RecipeJson.Options).Length;

    public static StoredDocument<T> Read(JsonElement stored)
    {
        var value = Shape.Complete(stored).Deserialize<T>(RecipeJson.Options)
            ?? throw new InvalidDataException($"The store holds an empty document where a {typeof(T).Name} belongs.");
        return new StoredDocument<T>(value, Shape.HasUnknown(stored) ? stored.Clone() : null);
    }

    /// <summary>This document with another value, still holding its unknown fields.</summary>
    public StoredDocument<T> WithValue(T value) => new(value, _source);

    public void WriteTo(Utf8JsonWriter writer)
    {
        if (_source is not { } source)
        {
            JsonSerializer.Serialize(writer, Value, RecipeJson.Options);
            return;
        }

        var document = JsonNode.Parse(JsonSerializer.SerializeToUtf8Bytes(Value, RecipeJson.Options))!.AsObject();
        Shape.KeepUnknown(source, document);
        document.WriteTo(writer, RecipeJson.Options);
    }
}

/// <summary>Reads and writes a <see cref="StoredDocument{T}"/> as the document itself, with nothing around it.</summary>
internal sealed class StoredDocumentConverter : JsonConverterFactory
{
    public override bool CanConvert(Type typeToConvert) =>
        typeToConvert.IsGenericType && typeToConvert.GetGenericTypeDefinition() == typeof(StoredDocument<>);

    public override JsonConverter CreateConverter(Type typeToConvert, JsonSerializerOptions options) =>
        (JsonConverter)Activator.CreateInstance(typeof(Converter<>).MakeGenericType(typeToConvert.GetGenericArguments()))!;

    private sealed class Converter<T> : JsonConverter<StoredDocument<T>>
        where T : class
    {
        public override StoredDocument<T> Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
        {
            using var document = JsonDocument.ParseValue(ref reader);
            return StoredDocument<T>.Read(document.RootElement);
        }

        public override void Write(Utf8JsonWriter writer, StoredDocument<T> value, JsonSerializerOptions options) => value.WriteTo(writer);
    }
}

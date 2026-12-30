using System.Net;
using Microsoft.Azure.Cosmos;
using Microsoft.Azure.Cosmos.Serialization.HybridRow;
using Microsoft.Azure.Cosmos.Serialization.HybridRow.IO;
using Microsoft.Azure.Cosmos.Serialization.HybridRow.Layouts;
using Microsoft.Azure.Cosmos.Serialization.HybridRow.RecordIO;
using Microsoft.Azure.Cosmos.Serialization.HybridRow.Schemas;

namespace RecipeVault.Tests;

/// <summary>
/// The binary form the SDK sends a transactional batch in and reads its answer from, for
/// <see cref="InProcessCosmosDatabase"/>. The row layouts are the SDK's own, from the schema it carries.
/// Only batches of deletes are read; any other operation is refused.
/// </summary>
internal static class CosmosBatchWire
{
    private const int DeleteOperation = 4;

    private static readonly Namespace Schema = LoadSchema();
    private static readonly LayoutResolverNamespace Layouts = new(Schema);
    private static readonly Layout ResultLayout = Layouts.Resolve(Schema.Schemas.Single(s => s.Name == "BatchResult").SchemaId);

    internal sealed record Delete(string Id, string? IfMatch);

    public static async Task<IReadOnlyList<Delete>> ReadDeletesAsync(Stream body)
    {
        var deletes = new List<Delete>();
        Check(await RecordIOStream.ReadRecordIOAsync(
            body,
            (ReadOnlyMemory<byte> record) =>
            {
                deletes.Add(ReadDelete(record));
                return Result.Success;
            },
            (ReadOnlyMemory<byte> _) => Result.Success,
            new MemorySpanResizer<byte>(1024)));
        return deletes;
    }

    public static async Task<Stream> WriteResultsAsync(IReadOnlyList<HttpStatusCode> results)
    {
        var body = new MemoryStream();
        Check(await RecordIOStream.WriteRecordIOAsync(
            body,
            new Segment("batch", Schema),
            (long index, out ReadOnlyMemory<byte> record) =>
            {
                // An empty record ends the stream.
                record = index < results.Count ? WriteResult(results[(int)index]) : ReadOnlyMemory<byte>.Empty;
                return Result.Success;
            },
            new MemorySpanResizer<byte>(1024)));
        body.Position = 0;
        return body;
    }

    private static Delete ReadDelete(ReadOnlyMemory<byte> record)
    {
        string? id = null;
        string? ifMatch = null;
        var row = new RowReader(record, HybridRowVersion.V1, Layouts);
        while (row.Read())
        {
            switch (row.Path.ToString())
            {
                case "operationType":
                    Check(row.ReadInt32(out var operation));
                    if (operation != DeleteOperation)
                    {
                        throw new NotSupportedException($"Only deletes are served in a batch by this fake, not operation {operation}.");
                    }

                    break;
                case "id":
                    Check(row.ReadString(out id));
                    break;
                case "ifMatch":
                    Check(row.ReadString(out ifMatch));
                    break;
            }
        }

        return new Delete(id ?? throw new InvalidDataException("A delete in the batch names no document."), ifMatch);
    }

    private static ReadOnlyMemory<byte> WriteResult(HttpStatusCode status)
    {
        var resizer = new MemorySpanResizer<byte>(256);
        var row = new RowBuffer(256, resizer);
        row.InitLayout(HybridRowVersion.V1, ResultLayout, Layouts);
        Check(RowWriter.WriteBuffer(
            ref row,
            (int)status,
            static (ref RowWriter writer, TypeArgument _, int code) => writer.WriteInt32("statusCode", code)));
        return resizer.Memory[..row.Length].ToArray();
    }

    private static Namespace LoadSchema()
    {
        const string Name = "Microsoft.Azure.Cosmos.Batch.HybridRowBatchSchemas.json";
        using var stream = typeof(CosmosClient).Assembly.GetManifestResourceStream(Name)
            ?? throw new InvalidOperationException($"The Cosmos DB SDK no longer carries {Name}.");
        using var reader = new StreamReader(stream);
        return Namespace.Parse(reader.ReadToEnd());
    }

    private static void Check(Result result)
    {
        if (result != Result.Success)
        {
            throw new InvalidDataException($"The batch could not be read or written: {result}.");
        }
    }
}

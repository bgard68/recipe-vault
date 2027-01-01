using System.Runtime.CompilerServices;
using RecipeVault.DataCopy;
using RecipeVault.DataCopy.Commands;
using RecipeVault.DataCopy.CosmosDb;

namespace RecipeVault.DataCopyTests;

/// <summary>An imitated Cosmos DB, a real PostgreSQL, a clock, and everything the tool has printed.</summary>
internal sealed class Rig : IAsyncDisposable
{
    private readonly List<TestDatabase> _databases = [];

    public SkippingClock Clock { get; } = new();

    public FakeCosmos Cosmos { get; }

    public CosmosDocuments CosmosDocuments { get; }

    public StringWriter Output { get; } = new();

    public TestDatabase Postgres => _databases[0];

    private Rig()
    {
        Cosmos = new FakeCosmos(Clock);
        CosmosDocuments = new CosmosDocuments(Cosmos, Clock);
    }

    public static async Task<Rig> CreateAsync(bool filled = false)
    {
        var rig = new Rig();
        await rig.AnotherPostgresAsync();
        if (filled)
        {
            MadeUpData.Fill(rig.Cosmos);
        }

        return rig;
    }

    public async Task<TestDatabase> AnotherPostgresAsync()
    {
        var database = await TestDatabase.CreateAsync(Clock);
        _databases.Add(database);
        return database;
    }

    /// <summary>From Cosmos DB to PostgreSQL, unless told otherwise.</summary>
    public Task<ExitCode> RunAsync(
        CopyCommandName command,
        IDocumentSource? from = null,
        IDocumentTarget? to = null,
        bool resume = false,
        CancellationToken cancellationToken = default) =>
        Run.CommandAsync(command, resume, from ?? CosmosDocuments, to ?? Postgres.Documents, Output, Clock, cancellationToken);

    public async ValueTask DisposeAsync()
    {
        foreach (var database in _databases)
        {
            await database.DisposeAsync();
        }
    }
}

/// <summary>A target that does something of the test's own before a certain document is written.</summary>
internal sealed class InterruptedTarget(IDocumentTarget target, int atInsert, Func<Task> interrupt) : IDocumentTarget
{
    public int Inserts { get; private set; }

    public string Name => target.Name;

    public bool KeepsVersions => target.KeepsVersions;

    public TimeSpan ExpirySlack => target.ExpirySlack;

    public Task CheckAsync(CancellationToken cancellationToken) => target.CheckAsync(cancellationToken);

    public Task<IReadOnlyDictionary<string, long>> ListPartitionsAsync(CancellationToken cancellationToken) =>
        target.ListPartitionsAsync(cancellationToken);

    public async IAsyncEnumerable<CopyDocument> ReadAsync(string partition, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        await foreach (var document in target.ReadAsync(partition, cancellationToken))
        {
            yield return document;
        }
    }

    public string? WhyNot(CopyDocument document) => target.WhyNot(document);

    public async Task InsertAsync(CopyDocument document, CancellationToken cancellationToken)
    {
        if (++Inserts == atInsert)
        {
            await interrupt();
        }

        await target.InsertAsync(document, cancellationToken);
    }
}

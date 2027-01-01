namespace RecipeVault.DataCopy;

/// <summary>A database to read from. Nothing here can change it, and a copy gets its source only as this.</summary>
internal interface IDocumentSource
{
    /// <summary>"Cosmos DB" or "PostgreSQL".</summary>
    string Name { get; }

    /// <summary>Refuses a database that is not set up as the app's is.</summary>
    Task CheckAsync(CancellationToken cancellationToken);

    /// <summary>Every partition that holds something, whoever's it is, with how many documents.</summary>
    Task<IReadOnlyDictionary<string, long>> ListPartitionsAsync(CancellationToken cancellationToken);

    /// <summary>Everything in one partition, expired documents too if the database still has them, a few at a time.</summary>
    /// <exception cref="CopyException">There is a kind nobody knows.</exception>
    IAsyncEnumerable<CopyDocument> ReadAsync(string partition, CancellationToken cancellationToken);
}

/// <summary>A database to copy to.</summary>
internal interface IDocumentTarget : IDocumentSource
{
    /// <summary>Whether it stores the version it is given. Cosmos DB makes an <c>_etag</c> of its own.</summary>
    bool KeepsVersions { get; }

    /// <summary>How far a document's end may be from the source's: Cosmos DB counts it in whole seconds from its own clock.</summary>
    TimeSpan ExpirySlack { get; }

    /// <summary>Why it cannot store this document, or null when it can.</summary>
    string? WhyNot(CopyDocument document);

    /// <summary>Adds it. Never takes the place of a document that is there.</summary>
    /// <exception cref="CopyException">There is one with that id, which this run did not write.</exception>
    Task InsertAsync(CopyDocument document, CancellationToken cancellationToken);
}

namespace RecipeVault.Application.Recipes;

public enum RecipeResultStatus
{
    Ok,
    NotFound,
    Invalid,

    /// <summary>Other requests kept changing the recipe while this one tried to update it.</summary>
    Conflict,

    /// <summary>
    /// The caller's expected version (an HTTP <c>If-Match</c>) is not the stored one: the recipe
    /// changed since they read it. <see cref="RecipeResult{T}.Version"/> is the current version.
    /// </summary>
    PreconditionFailed,

    /// <summary>
    /// The request's Idempotency-Key was already used for a different request (another body):
    /// HTTP 422 in the IETF idempotency-key draft. Nothing was written.
    /// </summary>
    KeyReused,

    /// <summary>
    /// The write would take the user past <see cref="RecipeService.MaxRecipesPerUser"/> recipes, or
    /// past <see cref="RecipeStorageLimit.MaxBytesPerUser"/> for all of them together (HTTP 422).
    /// Nothing was written.
    /// </summary>
    LimitReached,
}

/// <summary>
/// The outcome of a recipe use case: the value, "not found", or the caller's mistake with a
/// message fit to show them. Unexpected failures are exceptions, not results.
/// </summary>
public sealed record RecipeResult<T>
{
    private RecipeResult(
        RecipeResultStatus status,
        T? value,
        string? error,
        string? version = null,
        IReadOnlyDictionary<string, string>? versions = null)
    {
        Status = status;
        Value = value;
        Error = error;
        Version = version;
        Versions = versions;
    }

    public RecipeResultStatus Status { get; }

    public T? Value { get; }

    public string? Error { get; }

    /// <summary>
    /// The store's version of the one recipe this result is about (a strong entity tag, quoted):
    /// the saved version on <see cref="RecipeResultStatus.Ok"/>, the current version on
    /// <see cref="RecipeResultStatus.PreconditionFailed"/>. Null when there is no single recipe.
    /// </summary>
    public string? Version { get; }

    /// <summary>
    /// For a result about several recipes (an import, a samples restore): each saved recipe's
    /// store version, by recipe id, in the same form as <see cref="Version"/>. Null otherwise.
    /// </summary>
    public IReadOnlyDictionary<string, string>? Versions { get; }

    public static RecipeResult<T> Ok(T value) => new(RecipeResultStatus.Ok, value, null);

    public static RecipeResult<T> Ok(T value, string version) => new(RecipeResultStatus.Ok, value, null, version);

    public static RecipeResult<T> Ok(T value, IReadOnlyDictionary<string, string> versions) =>
        new(RecipeResultStatus.Ok, value, null, versions: versions);

    public static RecipeResult<T> LimitReached(string error) => new(RecipeResultStatus.LimitReached, default, error);

    public static RecipeResult<T> PreconditionFailed(string currentVersion, string error) =>
        new(RecipeResultStatus.PreconditionFailed, default, error, currentVersion);

    public static RecipeResult<T> NotFound() => new(RecipeResultStatus.NotFound, default, null);

    public static RecipeResult<T> Invalid(string error) => new(RecipeResultStatus.Invalid, default, error);

    public static RecipeResult<T> Conflict(string error) => new(RecipeResultStatus.Conflict, default, error);

    public static RecipeResult<T> KeyReused(string error) => new(RecipeResultStatus.KeyReused, default, error);
}

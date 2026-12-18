namespace RecipeVault.Application.Recipes;

public enum RecipeResultStatus
{
    Ok,
    NotFound,
    Invalid,

    /// <summary>Other requests kept changing the recipe while this one tried to update it.</summary>
    Conflict,
}

/// <summary>
/// The outcome of a recipe use case: the value, "not found", or the caller's mistake with a
/// message fit to show them. Unexpected failures are exceptions, not results.
/// </summary>
public sealed record RecipeResult<T>
{
    private RecipeResult(RecipeResultStatus status, T? value, string? error)
    {
        Status = status;
        Value = value;
        Error = error;
    }

    public RecipeResultStatus Status { get; }

    public T? Value { get; }

    public string? Error { get; }

    public static RecipeResult<T> Ok(T value) => new(RecipeResultStatus.Ok, value, null);

    public static RecipeResult<T> NotFound() => new(RecipeResultStatus.NotFound, default, null);

    public static RecipeResult<T> Invalid(string error) => new(RecipeResultStatus.Invalid, default, error);

    public static RecipeResult<T> Conflict(string error) => new(RecipeResultStatus.Conflict, default, error);
}

using System.Diagnostics.CodeAnalysis;

namespace RecipeVault.Domain.Kitchen;

/// <summary>Either a valid document or the message explaining why the input was refused.</summary>
public sealed record KitchenBuildResult<T>
    where T : class
{
    private KitchenBuildResult(T? document, string? error)
    {
        Document = document;
        Error = error;
    }

    public T? Document { get; }

    public string? Error { get; }

    [MemberNotNullWhen(true, nameof(Document))]
    [MemberNotNullWhen(false, nameof(Error))]
    public bool IsValid => Document is not null;

    public static KitchenBuildResult<T> Valid(T document) => new(document, null);

    public static KitchenBuildResult<T> Invalid(string error) => new(null, error);
}

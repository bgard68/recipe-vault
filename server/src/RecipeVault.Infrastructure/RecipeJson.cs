using System.Text.Json;
using System.Text.Json.Serialization;

namespace RecipeVault.Infrastructure;

/// <summary>
/// How recipes are stored as JSON, in Cosmos and in the local file: camelCase names (the frontend
/// contract and the existing documents) and absent optional links rather than <c>null</c>.
/// </summary>
public static class RecipeJson
{
    public static JsonSerializerOptions Options { get; } = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    /// <summary>Same as <see cref="Options"/>, indented, for the human-readable local file.</summary>
    public static JsonSerializerOptions Indented { get; } = new(Options) { WriteIndented = true };
}

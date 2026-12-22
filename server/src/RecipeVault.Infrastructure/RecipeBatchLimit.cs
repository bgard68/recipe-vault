using System.Text.Json;
using RecipeVault.Domain.Recipes;

namespace RecipeVault.Infrastructure;

/// <summary>
/// The size limit on one all-or-nothing save of several recipes (an import, a samples restore).
/// Cosmos DB refuses a transactional batch whose request is over 2 MB, and the import body cap
/// (1 MiB) does not keep a batch under that: the stored JSON escapes every non-ASCII character as
/// \uXXXX (6 bytes for what was 2 or 3 bytes of UTF-8 in the request; the HTML-sensitive ASCII
/// characters such as &lt; and + are escaped too) and adds the ids, the owner and the timestamps. So the batch is measured before it is sent, and refused whole with
/// <see cref="RecipeBatchTooLargeException"/> -- never split, which would make an import half
/// succeed. The local-file store applies the same limit, so both stores accept the same imports.
/// </summary>
public static class RecipeBatchLimit
{
    /// <summary>
    /// Most bytes of serialized recipes one batch may carry: 1.8 MB, leaving 200 KB of the 2 MB
    /// Cosmos DB batch limit for what the measurement does not see -- the batch's own framing
    /// for up to 100 operations, and the samples marker document. An estimate with headroom, not
    /// a measured bound.
    /// </summary>
    public const int MaxBatchBytes = 1_800_000;

    /// <summary>The serialized size of <paramref name="recipes"/> as the stores write them (<see cref="RecipeJson.Options"/>).</summary>
    public static long SerializedBytes(IEnumerable<Recipe> recipes) =>
        recipes.Sum(r => (long)JsonSerializer.SerializeToUtf8Bytes(r, RecipeJson.Options).Length);

    /// <summary>Throws <see cref="RecipeBatchTooLargeException"/> when the batch is over <see cref="MaxBatchBytes"/>.</summary>
    public static void EnsureFits(IReadOnlyList<Recipe> recipes)
    {
        var size = SerializedBytes(recipes);
        if (size > MaxBatchBytes)
        {
            throw new RecipeBatchTooLargeException(size, MaxBatchBytes);
        }
    }

    /// <summary>
    /// Throws <see cref="RecipeTooLargeException"/> when one recipe of <paramref name="serializedBytes"/>
    /// (as the stores write it) is over <see cref="MaxBatchBytes"/>. For an update: its request body
    /// may be as large as an import's, and escaping can take that past Cosmos DB's 2 MB item limit,
    /// which would otherwise surface as an unexpected error. The same bound as a batch, so any
    /// recipe an import could save can also be saved again.
    /// </summary>
    public static void EnsureRecipeFits(long serializedBytes)
    {
        if (serializedBytes > MaxBatchBytes)
        {
            throw new RecipeTooLargeException(serializedBytes, MaxBatchBytes);
        }
    }
}

/// <summary>
/// One recipe too large to store (<see cref="RecipeBatchLimit.EnsureRecipeFits"/>). Nothing was
/// written. The HTTP layer answers it with 413. The message holds sizes only, never recipe content.
/// </summary>
public sealed class RecipeTooLargeException(long size, int limit)
    : InvalidOperationException($"The recipe is {size} bytes, over the {limit}-byte limit; nothing was saved.");

/// <summary>
/// A batch of recipes too large to save in one all-or-nothing step (<see cref="RecipeBatchLimit"/>).
/// Nothing was written. The HTTP layer answers it with 413 and asks the user to split the import.
/// The message holds sizes only, never recipe content.
/// </summary>
public sealed class RecipeBatchTooLargeException(long size, int limit)
    : InvalidOperationException($"The batch is {size} bytes, over the {limit}-byte limit for one save; nothing was saved.")
{
    public long Size { get; } = size;

    public int Limit { get; } = limit;
}

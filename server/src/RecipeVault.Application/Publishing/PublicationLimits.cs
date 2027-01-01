namespace RecipeVault.Application.Publishing;

/// <summary>
/// How much can be public. Soft limits: requests at the same moment can each see room for one more. A change
/// that makes nothing bigger than it was is never refused, so what is over a limit can still be updated.
/// </summary>
public static class PublicationLimits
{
    public const int MaxPublications = 50;

    /// <summary>Recipes for new accounts. They are written in one batch with the samples, which holds 100 operations.</summary>
    public const int MaxForNewAccounts = 20;

    /// <summary>Pictures of the owner's own, at most 100 KB each: a visitor who sees them all loads 2 MB.</summary>
    public const int MaxPhotos = 20;

    /// <summary>Largest public recipe without its picture, as stored JSON. An ordinary one is about 2 KB.</summary>
    public const int MaxContentBytes = 40_000;

    /// <summary>All recipes for new accounts together: they are written in one batch, on somebody's very first request.</summary>
    public const int MaxNewAccountBytes = 200_000;

    /// <summary>All public recipes together: every visitor of the demo gets them in one answer.</summary>
    public const int MaxTotalBytes = 400_000;

    public const string TooLargeMessage = "This recipe is too long to make public. Shorten it and try again.";

    public const string NewAccountsFullMessage =
        "The recipes for new accounts are too long together. Shorten one, or take one out, and try again.";

    public const string TotalFullMessage =
        "Your public recipes are too long together: 400 KB is the most there can be. Shorten one, or remove one, and try again.";

    public static readonly string FullMessage =
        $"You can make up to {MaxPublications} recipes public. Remove one to add another.";

    public static readonly string NewAccountsCountMessage =
        $"New accounts get {MaxForNewAccounts} of your recipes, the most there can be. Take one out to add another.";

    public static readonly string PhotosFullMessage =
        $"{MaxPhotos} of your own photos are in the demo, the most there can be. Leave this one out, or take another out first.";

    // Each message with its code, in this one place: a refusal is made of one of these and of nothing else.
    private static readonly Limit Recipes = new("recipes", FullMessage);
    private static readonly Limit NewAccountsCount = new("newAccounts", NewAccountsCountMessage);
    private static readonly Limit NewAccountsSize = new("newAccounts", NewAccountsFullMessage);
    private static readonly Limit RecipeSize = new("recipeSize", TooLargeMessage);
    private static readonly Limit Total = new("total", TotalFullMessage);
    private static readonly Limit Photos = new("photos", PhotosFullMessage);

    private static readonly Limit[] All = [Recipes, NewAccountsCount, NewAccountsSize, RecipeSize, Total, Photos];

    /// <summary>
    /// Which limit a refusal with this message is about, as the web app is told; null when it is none of
    /// these. By the message, because that is all that a RecipeResult carries.
    /// </summary>
    public static string? CodeOf(string? message) => All.FirstOrDefault(limit => limit.Message == message)?.Code;

    /// <summary>The message why there is no room for <paramref name="wanted"/>; null when there is.</summary>
    /// <param name="wanted">What is to be public.</param>
    /// <param name="existing">What is public of the same recipe now; null when nothing is.</param>
    /// <param name="others">The owner's other publications.</param>
    internal static string? RefusalFor(Publication wanted, Publication? existing, IReadOnlyList<Publication> others) =>
        LimitFor(wanted, existing, others)?.Message;

    private static Limit? LimitFor(Publication wanted, Publication? existing, IReadOnlyList<Publication> others)
    {
        var size = wanted.Content.SizeInBytes();
        var sizeBefore = existing?.Content.SizeInBytes() ?? 0;
        if (existing is null && others.Count >= MaxPublications)
        {
            return Recipes;
        }

        if (size > MaxContentBytes && size > sizeBefore)
        {
            return RecipeSize;
        }

        if (wanted.ForNewAccounts && NewAccountsRefusal(size, existing?.ForNewAccounts == true ? sizeBefore : null, others) is { } refusal)
        {
            return refusal;
        }

        if (size > sizeBefore && size + others.Sum(p => p.Content.SizeInBytes()) > MaxTotalBytes)
        {
            return Total;
        }

        return wanted.Content.Photo is not null
            && existing?.Content.Photo is null
            && others.Count(p => p.Content.Photo is not null) >= MaxPhotos
                ? Photos
                : null;
    }

    /// <param name="size">The recipe's own size.</param>
    /// <param name="sizeBefore">What new accounts get of it now; null when they do not get it.</param>
    /// <param name="others">The owner's other publications.</param>
    private static Limit? NewAccountsRefusal(int size, int? sizeBefore, IReadOnlyList<Publication> others)
    {
        var given = others.Where(p => p.ForNewAccounts).ToList();
        return sizeBefore is null && given.Count >= MaxForNewAccounts ? NewAccountsCount
            : size > (sizeBefore ?? 0) && size + given.Sum(p => p.Content.SizeInBytes()) > MaxNewAccountBytes ? NewAccountsSize
            : null;
    }

    private sealed record Limit(string Code, string Message);
}

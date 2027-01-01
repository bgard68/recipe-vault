namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// The <c>Publishing</c> configuration section. While <see cref="OwnerUserId"/> is empty nobody may make
/// a recipe public, none is, and new accounts get only the built-in samples; what is stored stays, so
/// setting it again brings the public recipes back.
/// </summary>
public sealed class PublishingOptions
{
    public const string SectionName = "Publishing";

    /// <summary>
    /// The user id of the one account that may publish, compared exactly. Never in the repository, in a
    /// log or in an answer to anyone else.
    /// </summary>
    public string? OwnerUserId { get; set; }
}

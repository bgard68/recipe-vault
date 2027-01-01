namespace RecipeVault.WebApi.Hosting;

/// <summary>
/// How much the API sends per UTC day, bound from the <c>DailyBytes</c> configuration section. In
/// megabytes of 1,000,000 bytes, the smaller of the two meanings, so the count errs on the safe side.
/// "Refuse" is where the next request gets a 429; "cut" is where an answer already being sent is
/// broken off, because one that began just under the first limit can still be large.
/// </summary>
public sealed class DailyByteOptions
{
    public const string SectionName = "DailyBytes";

    public const long BytesPerMegabyte = 1_000_000;

    /// <summary>Whether the budgets hold. Not set: only on App Service, whose daily limit they protect.</summary>
    public bool? Enabled { get; set; }

    /// <summary>Recipe lists (<c>GET /api/recipes</c>), per signed-in user.</summary>
    public int UserListsRefuseMegabytes { get; set; } = 25;

    public int UserListsCutMegabytes { get; set; } = 30;

    /// <summary>The user's own pictures (<c>GET /api/recipes/{id}/photo</c>), per signed-in user.</summary>
    public int UserPhotosRefuseMegabytes { get; set; } = 25;

    public int UserPhotosCutMegabytes { get; set; } = 30;

    /// <summary>Everything else a signed-in user is sent.</summary>
    public int UserOtherRefuseMegabytes { get; set; } = 15;

    /// <summary>
    /// Reads (GET) among those only: nothing caps how many run at once, so without it a minute's worth
    /// of large recipes requested together would all get in before any was counted. The answer to a save
    /// is never cut, because the save would look failed.
    /// </summary>
    public int UserOtherReadsCutMegabytes { get; set; } = 20;

    /// <summary>Shared links opened (<c>POST /api/shared</c>), per client address.</summary>
    public int SharedRefuseMegabytes { get; set; } = 3;

    public int SharedCutMegabytes { get; set; } = 5;

    /// <summary>Shared links opened by everyone together.</summary>
    public int SharedInTotalRefuseMegabytes { get; set; } = 30;

    public int SharedInTotalCutMegabytes { get; set; } = 35;

    /// <summary>Public recipes and their pictures (<c>GET /api/public/...</c>), per client address.</summary>
    public int PublicRefuseMegabytes { get; set; } = 4;

    public int PublicCutMegabytes { get; set; } = 6;

    /// <summary>
    /// Public recipes and pictures sent to everyone together: from here on, the pictures are refused.
    /// Before the recipes, which the demo can show without them.
    /// </summary>
    public int PublicInTotalRefusePhotosMegabytes { get; set; } = 16;

    public int PublicInTotalRefuseMegabytes { get; set; } = 20;

    public int PublicInTotalCutMegabytes { get; set; } = 25;

    /// <summary>
    /// Everything the API sends: from here on, pictures are refused, the public ones too. Well before the lists, which are
    /// what the app cannot do without, so that pictures cannot use up their share.
    /// </summary>
    public int AppRefusePhotosMegabytes { get; set; } = 80;

    /// <summary>Everything the API sends: from here on, lists, shared links and public recipes are refused.</summary>
    public int AppRefuseListsAndSharedMegabytes { get; set; } = 110;

    /// <summary>Everything the API sends: from here on, the other signed-in answers are refused too.</summary>
    public int AppRefuseOtherMegabytes { get; set; } = 150;

    /// <summary>
    /// Everything the API sends: here, every answer being sent but that to a save is broken off.
    /// Several accounts that start large reads together are all let in before any of it is counted.
    /// </summary>
    public int AppCutMegabytes { get; set; } = 155;

    internal bool AllPositive =>
        UserListsRefuseMegabytes > 0 && UserListsCutMegabytes > 0
        && UserPhotosRefuseMegabytes > 0 && UserPhotosCutMegabytes > 0 && AppRefusePhotosMegabytes > 0
        && UserOtherRefuseMegabytes > 0 && UserOtherReadsCutMegabytes > 0
        && SharedRefuseMegabytes > 0 && SharedCutMegabytes > 0
        && SharedInTotalRefuseMegabytes > 0 && SharedInTotalCutMegabytes > 0
        && PublicRefuseMegabytes > 0 && PublicCutMegabytes > 0 && PublicInTotalRefusePhotosMegabytes > 0
        && PublicInTotalRefuseMegabytes > 0 && PublicInTotalCutMegabytes > 0
        && AppRefuseListsAndSharedMegabytes > 0 && AppRefuseOtherMegabytes > 0 && AppCutMegabytes > 0;

    /// <summary>A cut below its refusal would break off answers that were let in on purpose.</summary>
    internal bool NoCutBelowItsRefusal =>
        UserListsCutMegabytes >= UserListsRefuseMegabytes
        && UserPhotosCutMegabytes >= UserPhotosRefuseMegabytes
        && UserOtherReadsCutMegabytes >= UserOtherRefuseMegabytes
        && SharedCutMegabytes >= SharedRefuseMegabytes
        && SharedInTotalCutMegabytes >= SharedInTotalRefuseMegabytes
        && PublicCutMegabytes >= PublicRefuseMegabytes
        && PublicInTotalCutMegabytes >= PublicInTotalRefuseMegabytes
        && PublicInTotalCutMegabytes >= PublicInTotalRefusePhotosMegabytes
        && AppCutMegabytes >= AppRefuseListsAndSharedMegabytes
        && AppCutMegabytes >= AppRefuseOtherMegabytes;
}

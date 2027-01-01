using RecipeVault.Infrastructure.StoredForm;

namespace RecipeVault.Infrastructure.Cosmos;

/// <summary>The recipe's picture. <see cref="Data"/> is base64 in the JSON, as in <see cref="PhotoDocument"/>.</summary>
internal sealed record DeletedPhotoDocument(string Id, string UserId, string DocType, string Hash, byte[] Data, int Ttl) : IStoredBlank
{
    public static object Blank => new DeletedPhotoDocument(Id: "", UserId: "", DocType: "", Hash: "", Data: [], Ttl: DeletedDocTypes.KeptTtl);
}

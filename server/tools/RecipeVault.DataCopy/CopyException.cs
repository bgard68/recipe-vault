namespace RecipeVault.DataCopy;

/// <summary>
/// The run has to stop. The message is shown as it is, so it holds only what the output may hold: kinds,
/// counts, "user 1" and codes. Never an id, a title, a text or a part of a connection.
/// </summary>
internal sealed class CopyException(string message) : Exception(message);

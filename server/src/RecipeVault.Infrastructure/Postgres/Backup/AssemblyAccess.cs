using System.Runtime.CompilerServices;

// The restore tool reads what this folder writes, and both must agree on every byte, so it uses these classes.
[assembly: InternalsVisibleTo("RecipeVault.Restore")]
[assembly: InternalsVisibleTo("RecipeVault.Restore.Tests")]

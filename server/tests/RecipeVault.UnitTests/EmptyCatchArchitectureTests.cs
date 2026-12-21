using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// No silent catch in the API's code: every catch clause in server/src either does something or
/// says, in a comment inside its block, why doing nothing is right. CodeQL runs only its
/// security queries here and ESLint covers the TypeScript, so without this nothing would stop an
/// empty C# catch. Comment-only bodies are allowed on purpose: that is the written reason.
/// </summary>
public sealed class EmptyCatchArchitectureTests
{
    [Fact]
    public void No_catch_in_server_src_is_empty_without_a_comment()
    {
        var source = SourceRoot();
        var files = Directory.EnumerateFiles(source, "*.cs", SearchOption.AllDirectories)
            .Where(path => !IsBuildOutput(source, path))
            .ToList();
        Assert.NotEmpty(files);

        var offenders = files
            .SelectMany(path => EmptyCatchDetector.Find(File.ReadAllText(path))
                .Select(line => $"{Path.GetRelativePath(source, path)}:{line}"))
            .ToList();

        Assert.True(
            offenders.Count == 0,
            "A catch must handle the exception or say why not in a comment inside its block:" +
            Environment.NewLine + string.Join(Environment.NewLine, offenders));
    }

    [Fact]
    public void The_detector_flags_an_empty_catch_and_names_its_line()
    {
        const string code = """
            class C
            {
                void M()
                {
                    try { Work(); }
                    catch (System.IO.IOException)
                    {
                    }

                    try { Work(); } catch { }
                }

                void Work() { }
            }
            """;

        Assert.Equal([6, 10], EmptyCatchDetector.Find(code));
    }

    [Fact]
    public void The_detector_flags_an_empty_catch_with_a_filter()
    {
        const string code = """
            class C
            {
                void M()
                {
                    try { } catch (System.Exception e) when (e is System.IO.IOException) { }
                }
            }
            """;

        Assert.Equal([5], EmptyCatchDetector.Find(code));
    }

    [Fact]
    public void The_detector_accepts_a_commented_or_non_empty_catch()
    {
        const string code = """
            class C
            {
                int M()
                {
                    try { } catch (System.IO.IOException)
                    {
                        // The file may already be gone, which is the state this wanted.
                    }

                    try { } catch (System.IO.IOException) { /* nothing to undo: no write started */ }

                    try { } catch (System.IO.IOException)
                    {
                        return 1;
                    }

                    return 0;
                }
            }
            """;

        Assert.Empty(EmptyCatchDetector.Find(code));
    }

    [Fact]
    public void A_comment_after_the_catch_block_does_not_count_as_its_reason()
    {
        const string code = """
            class C
            {
                void M()
                {
                    try { } catch { } // outside the block
                }
            }
            """;

        Assert.Equal([5], EmptyCatchDetector.Find(code));
    }

    /// <summary>server/src, found by walking up from the test binaries to the folder holding RecipeVault.slnx.</summary>
    private static string SourceRoot()
    {
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            if (File.Exists(Path.Combine(directory.FullName, "RecipeVault.slnx")))
            {
                return Path.Combine(directory.FullName, "src");
            }
        }

        throw new DirectoryNotFoundException($"No RecipeVault.slnx above {AppContext.BaseDirectory}.");
    }

    /// <summary>bin/ and obj/ hold generated code, not the API's own source.</summary>
    private static bool IsBuildOutput(string root, string path) =>
        Path.GetRelativePath(root, path)
            .Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
            .Any(segment => segment is "bin" or "obj");
}

/// <summary>Finds catch clauses whose block has no statements and no comment inside it.</summary>
internal static class EmptyCatchDetector
{
    /// <summary>The 1-based line of each such catch keyword in <paramref name="code"/>.</summary>
    public static IReadOnlyList<int> Find(string code)
    {
        var root = CSharpSyntaxTree.ParseText(code).GetRoot();
        return root.DescendantNodes()
            .OfType<CatchClauseSyntax>()
            .Where(c => c.Block.Statements.Count == 0 && !HasCommentInside(c.Block))
            .Select(c => c.CatchKeyword.GetLocation().GetLineSpan().StartLinePosition.Line + 1)
            .ToList();
    }

    /// <summary>A comment between the braces: after '{' or before '}'.</summary>
    private static bool HasCommentInside(BlockSyntax block) =>
        block.OpenBraceToken.TrailingTrivia.Concat(block.CloseBraceToken.LeadingTrivia).Any(IsComment);

    private static bool IsComment(SyntaxTrivia trivia) =>
        trivia.IsKind(SyntaxKind.SingleLineCommentTrivia) || trivia.IsKind(SyntaxKind.MultiLineCommentTrivia);
}

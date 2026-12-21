using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Xunit;

namespace RecipeVault.UnitTests;

/// <summary>
/// No silent catch in the API's code: every catch clause in server/src either passes the exception
/// on (ends by rethrowing it, or by throwing a new one that keeps it as the inner exception) or
/// says, in a comment inside its block, why handling it there is right. A body that returns, logs
/// or assigns still swallows the exception, so it needs the comment too. CodeQL runs only its
/// security queries here and ESLint covers the TypeScript, so without this nothing would stop a
/// silent C# catch. Comment-only bodies are allowed on purpose: that is the written reason.
/// </summary>
public sealed class EmptyCatchArchitectureTests
{
    [Fact]
    public void No_catch_in_server_src_swallows_without_a_comment()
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
            "A catch must rethrow the exception (or wrap it as the inner exception) or say why not in a comment inside its block:" +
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
    public void The_detector_accepts_a_commented_catch_and_flags_one_that_returns_without_a_reason()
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

        Assert.Equal([12], EmptyCatchDetector.Find(code));
    }

    [Fact]
    public void The_detector_accepts_a_catch_that_rethrows()
    {
        const string code = """
            class C
            {
                void M(System.Action log)
                {
                    try { } catch (System.IO.IOException)
                    {
                        log();
                        throw;
                    }

                    try { } catch (System.IO.IOException e) when (e.HResult != 0)
                    {
                        throw;
                    }
                }
            }
            """;

        Assert.Empty(EmptyCatchDetector.Find(code));
    }

    [Fact]
    public void The_detector_accepts_a_catch_that_wraps_the_caught_exception_as_inner()
    {
        const string code = """
            class C
            {
                void M()
                {
                    try { } catch (System.IO.IOException e)
                    {
                        throw new System.InvalidOperationException("Could not read the store.", e);
                    }
                }
            }
            """;

        Assert.Empty(EmptyCatchDetector.Find(code));
    }

    [Fact]
    public void The_detector_flags_a_catch_that_returns_logs_or_assigns_without_a_comment()
    {
        const string code = """
            class C
            {
                int _failures;

                int M(System.Action<System.Exception> log)
                {
                    try { } catch (System.IO.IOException e)
                    {
                        log(e);
                    }

                    try { } catch (System.IO.IOException)
                    {
                        _failures++;
                    }

                    try { } catch (System.IO.IOException e) when (e.HResult != 0)
                    {
                        return -1;
                    }

                    return 0;
                }
            }
            """;

        Assert.Equal([7, 12, 17], EmptyCatchDetector.Find(code));
    }

    [Fact]
    public void The_detector_flags_a_catch_that_throws_a_new_exception_without_the_caught_one()
    {
        const string code = """
            class C
            {
                void M()
                {
                    try { } catch (System.IO.IOException)
                    {
                        throw new System.InvalidOperationException("Could not read the store.");
                    }

                    try { } catch (System.IO.IOException e)
                    {
                        throw new System.InvalidOperationException(e.Message);
                    }
                }
            }
            """;

        Assert.Equal([5, 10], EmptyCatchDetector.Find(code));
    }

    [Fact]
    public void The_detector_flags_a_catch_that_rethrows_on_only_some_paths()
    {
        const string code = """
            class C
            {
                int M(bool fatal)
                {
                    try { } catch (System.IO.IOException)
                    {
                        if (fatal)
                        {
                            throw;
                        }

                        return 1;
                    }

                    return 0;
                }
            }
            """;

        Assert.Equal([5], EmptyCatchDetector.Find(code));
    }

    [Fact]
    public void The_detector_accepts_a_reason_comment_anywhere_inside_a_swallowing_catch()
    {
        const string code = """
            class C
            {
                int M(bool fatal)
                {
                    try { } catch (System.IO.IOException)
                    {
                        Cleanup();
                        // A missing file is the state this wanted, so the caller sees success.
                        return 1;
                    }

                    try { } catch (System.IO.IOException)
                    {
                        // Losing the original is deliberate: its message names a private path.
                        throw new System.InvalidOperationException("Could not read the store.");
                    }

                    return 0;
                }

                void Cleanup() { }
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

/// <summary>
/// Finds catch clauses that swallow the exception without a reason comment inside their block.
/// A catch passes the exception on when its block ends in <c>throw;</c>, <c>throw e;</c> (the caught
/// object itself) or <c>throw new X(..., e)</c> (the caught object kept as an argument, normally the
/// inner exception), and nothing in the block can leave it another way (return, break, continue,
/// goto). Anything else swallows it - an empty body, one that returns, logs or assigns, a rethrow on
/// only some paths, or a new exception that drops the original - and needs a comment between the
/// braces naming what throws and why handling it there is right. A <c>when</c> filter changes
/// nothing: it narrows what is caught, and the body still swallows what it catches.
/// </summary>
internal static class EmptyCatchDetector
{
    /// <summary>The 1-based line of each such catch keyword in <paramref name="code"/>.</summary>
    public static IReadOnlyList<int> Find(string code)
    {
        var root = CSharpSyntaxTree.ParseText(code).GetRoot();
        return root.DescendantNodes()
            .OfType<CatchClauseSyntax>()
            .Where(c => !PassesTheExceptionOn(c) && !HasCommentInside(c.Block))
            .Select(c => c.CatchKeyword.GetLocation().GetLineSpan().StartLinePosition.Line + 1)
            .ToList();
    }

    private static bool PassesTheExceptionOn(CatchClauseSyntax clause)
    {
        if (clause.Block.Statements.LastOrDefault() is not ThrowStatementSyntax last
            || !KeepsTheCaughtException(last, clause.Declaration?.Identifier.ValueText))
        {
            return false;
        }

        return !OwnStatements(clause.Block).Any(node => node is ReturnStatementSyntax
            or BreakStatementSyntax or ContinueStatementSyntax or GotoStatementSyntax
            or YieldStatementSyntax);
    }

    /// <summary><c>throw;</c>, <c>throw e;</c>, or <c>throw new X(..., e, ...)</c> with <c>e</c> the caught exception.</summary>
    private static bool KeepsTheCaughtException(ThrowStatementSyntax statement, string? caught) =>
        statement.Expression switch
        {
            null => true,
            IdentifierNameSyntax name => !string.IsNullOrEmpty(caught) && name.Identifier.ValueText == caught,
            BaseObjectCreationExpressionSyntax creation => !string.IsNullOrEmpty(caught)
                && creation.ArgumentList is { } arguments
                && arguments.Arguments.Any(a => a.Expression is IdentifierNameSyntax n && n.Identifier.ValueText == caught),
            _ => false,
        };

    /// <summary>The block's nodes, leaving out lambdas and local functions: their statements do not leave the catch.</summary>
    private static IEnumerable<SyntaxNode> OwnStatements(BlockSyntax block) =>
        block.DescendantNodes(node => node is not (AnonymousFunctionExpressionSyntax or LocalFunctionStatementSyntax));

    /// <summary>A comment anywhere between the braces: after '{', between statements, or before '}'.</summary>
    private static bool HasCommentInside(BlockSyntax block) =>
        block.DescendantTrivia()
            .Where(trivia => trivia.SpanStart >= block.OpenBraceToken.Span.End
                && trivia.Span.End <= block.CloseBraceToken.SpanStart)
            .Any(IsComment);

    private static bool IsComment(SyntaxTrivia trivia) =>
        trivia.IsKind(SyntaxKind.SingleLineCommentTrivia) || trivia.IsKind(SyntaxKind.MultiLineCommentTrivia);
}

using System.Reflection;

namespace RecipeVault.Tests;

/// <summary>
/// A store that does not answer, for any store interface. Without an inner store no call is ever
/// answered. With one, every call goes to it, and only the methods named in <see cref="Unanswered"/>
/// get no answer, after the inner store has done the work: as when a write is stored and its answer
/// is lost. The calls do not watch their token, as some steps of the Cosmos DB SDK may not.
/// </summary>
public class UnansweredCalls : DispatchProxy
{
    private static readonly MethodInfo NeverOf = typeof(UnansweredCalls).GetMethod(nameof(Never), BindingFlags.NonPublic | BindingFlags.Static)!;

    private readonly TaskCompletionSource _reached = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private object? _inner;

    public HashSet<string> Unanswered { get; } = [];

    /// <summary>The token of the last unanswered call.</summary>
    public CancellationToken Token { get; private set; }

    /// <summary>Completes at the first call that gets no answer.</summary>
    public Task Reached => _reached.Task.WaitAsync(TimeSpan.FromSeconds(30));

    public static (TStore Store, UnansweredCalls Calls) Of<TStore>(TStore? inner = null, params string[] unanswered)
        where TStore : class
    {
        var store = Create<TStore, UnansweredCalls>();
        var calls = (UnansweredCalls)(object)store;
        calls._inner = inner;
        calls.Unanswered.UnionWith(unanswered);
        return (store, calls);
    }

    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
    {
        var answer = _inner is null ? null : targetMethod!.Invoke(_inner, args);
        if (_inner is not null && !Unanswered.Contains(targetMethod!.Name))
        {
            return answer;
        }

        Token = args!.OfType<CancellationToken>().Single();
        _reached.TrySetResult();
        var type = targetMethod!.ReturnType;
        return NeverOf.MakeGenericMethod(type.IsGenericType ? type.GetGenericArguments()[0] : typeof(object)).Invoke(null, null);
    }

    private static Task<T> Never<T>() => new TaskCompletionSource<T>().Task;
}

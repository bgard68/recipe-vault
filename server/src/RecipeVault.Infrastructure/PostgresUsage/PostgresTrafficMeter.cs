using System.Diagnostics.Metrics;

namespace RecipeVault.Infrastructure.PostgresUsage;

/// <summary>
/// Reports the bytes that come from PostgreSQL, as the driver itself counts them: everything in this process,
/// so the stores, the daily purge and the backup too, and nothing has to be added where they read. What TLS
/// adds is not in it.
/// </summary>
public sealed class PostgresTrafficMeter : IDisposable
{
    /// <summary>The driver's names. A test fails when a new version of the driver has others.</summary>
    public const string DriverMeter = "Npgsql";

    public const string BytesRead = "db.client.operation.npgsql.bytes_read";

    private readonly MeterListener _listener = new();
    private volatile bool _isCounting;

    /// <param name="read">Called with a number of bytes, from several threads, while the driver reads. Must be quick.</param>
    public PostgresTrafficMeter(Action<long> read)
    {
        ArgumentNullException.ThrowIfNull(read);
        _listener.InstrumentPublished = (instrument, listener) =>
        {
            if (instrument.Meter.Name == DriverMeter && instrument.Name == BytesRead)
            {
                listener.EnableMeasurementEvents(instrument);
                _isCounting = true;
            }
        };
        _listener.SetMeasurementEventCallback<long>((_, bytes, _, _) => read(bytes));
        _listener.SetMeasurementEventCallback<int>((_, bytes, _, _) => read(bytes));
        _listener.Start();
    }

    /// <summary>Whether the driver offers the count. It does from the moment its connections are set up.</summary>
    public bool IsCounting => _isCounting;

    public void Dispose() => _listener.Dispose();
}

using Microsoft.Azure.Cosmos;

namespace RecipeVault.CosmosTests;

/// <summary>
/// Test client only: adds up the request charge (RU) of every response that passes through it,
/// and counts the requests, so a test can measure what one repository call costs on the real
/// code path. <see cref="Requests"/> lets the test prove the handler saw the call at all.
/// </summary>
internal sealed class RequestChargeRecorder : RequestHandler
{
    private readonly Lock _gate = new();
    private double _charge;
    private int _requests;

    public double Charge
    {
        get
        {
            lock (_gate)
            {
                return _charge;
            }
        }
    }

    public int Requests
    {
        get
        {
            lock (_gate)
            {
                return _requests;
            }
        }
    }

    public void Reset()
    {
        lock (_gate)
        {
            _charge = 0;
            _requests = 0;
        }
    }

    public override async Task<ResponseMessage> SendAsync(RequestMessage request, CancellationToken cancellationToken)
    {
        var response = await base.SendAsync(request, cancellationToken);
        lock (_gate)
        {
            _charge += response.Headers.RequestCharge;
            _requests++;
        }

        return response;
    }
}

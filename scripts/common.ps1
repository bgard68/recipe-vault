# Helpers shared by the setup scripts. Dot-source it: . (Join-Path $PSScriptRoot 'common.ps1')
# It defines functions only and changes nothing when run.

function Write-Step { param([string]$Message) Write-Host "`n==> $Message" -ForegroundColor Cyan }
function Write-Ok { param([string]$Message) Write-Host "    $Message" -ForegroundColor Green }
function Write-Info { param([string]$Message) Write-Host "    $Message" -ForegroundColor Gray }

function Invoke-Native {
    <#
        Runs az or gh and returns stdout, failing loudly on a non-zero exit. stderr is kept
        apart, in memory, so a harmless warning never corrupts the output, and is shown on
        failure. Success is judged by the exit code alone. -InputText goes to its standard input,
        for a value that must not be in this machine's process list.
    #>
    [CmdletBinding(PositionalBinding = $false)]
    param(
        [Parameter(Mandatory, Position = 0)][string]$Command,
        [Parameter(Position = 1, ValueFromRemainingArguments)][string[]]$Arguments,
        [string]$InputText
    )
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    # What PowerShell sends to standard input. Set in this function only, whatever the shell's own is:
    # with a byte order mark, or in UTF-16, the receiver would read another name or value.
    if ($InputText) { $OutputEncoding = [System.Text.UTF8Encoding]::new($false) }
    try {
        $all = if ($InputText) { $InputText | & $Command @Arguments 2>&1 } else { & $Command @Arguments 2>&1 }
        $stderr = @($all | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] })
        $stdout = @($all | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] })
        if ($LASTEXITCODE -ne 0) {
            throw "$Command $($Arguments[0..1] -join ' ') failed (exit $LASTEXITCODE):`n$($stderr -join "`n")"
        }
        return ($stdout -join "`n")
    } finally {
        $ErrorActionPreference = $previous
    }
}

function Invoke-Graph {
    <# A Graph v1.0 call with a JSON body. Errors are not caught: a failed call stops the script. #>
    param(
        [Parameter(Mandatory)][ValidateSet('GET', 'POST', 'PATCH')][string]$Method,
        [Parameter(Mandatory)][string]$Path,
        [object]$Body
    )
    $request = @{ Method = $Method; Uri = "https://graph.microsoft.com/v1.0/$Path"; OutputType = 'PSObject' }
    if ($null -ne $Body) {
        $request.Body = $Body | ConvertTo-Json -Depth 20 -Compress
        $request.ContentType = 'application/json'
    }
    Invoke-MgGraphRequest @request
}

function ConvertTo-ODataLiteral {
    <# Quotes a value for an OData $filter: a single quote is doubled. #>
    param([Parameter(Mandatory)][string]$Value)
    "'" + $Value.Replace("'", "''") + "'"
}

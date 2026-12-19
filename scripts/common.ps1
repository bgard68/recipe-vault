# Helpers shared by the setup scripts. Dot-source it: . (Join-Path $PSScriptRoot 'common.ps1')
# It defines functions only and changes nothing when run.

function Write-Step { param([string]$Message) Write-Host "`n==> $Message" -ForegroundColor Cyan }
function Write-Ok { param([string]$Message) Write-Host "    $Message" -ForegroundColor Green }
function Write-Info { param([string]$Message) Write-Host "    $Message" -ForegroundColor Gray }

function Invoke-Native {
    <#
        Runs az or gh and returns stdout, failing loudly on a non-zero exit. stderr is kept
        apart, in memory, so a harmless warning never corrupts the output, and is shown on
        failure. Success is judged by the exit code alone.
    #>
    param(
        [Parameter(Mandatory)][string]$Command,
        [Parameter(ValueFromRemainingArguments)][string[]]$Arguments
    )
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $all = & $Command @Arguments 2>&1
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

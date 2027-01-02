#Requires -Version 7.4
<#
.SYNOPSIS
    For an API that is there already: prepares an empty PostgreSQL database at Neon for it, or gives the
    app's role a new password.

.DESCRIPTION
    A new installation does not need this script: ./scripts/provision-azure.ps1 -Database Postgres does the
    same while it makes the API.

    Without -NewPassword the API has to be on Cosmos DB, and stays there. The script makes the key for the
    backups, runs schema.sql and app-role.sql in an empty database, gives the app's role a random password
    that nobody sees, and stores the connection and the public key in Azure. No recipe is read or copied:
    for the move itself see docs/setup.md. Safe to run again while the database is empty.

    With -NewPassword the API has to be on PostgreSQL. The script reads its connection from Azure, signs in
    with it, and changes the password. Whoever is signed in as the app is thrown out. The API has no database
    from then until it has restarted with the new password, a few minutes. If the old password does not work
    any more, it asks for the line of the database's owner instead. Nothing else is changed.

    It asks for the line from Neon's Connect window and, for a new key, a passphrase, and shows neither. No
    secret is in a command, a file, a log or an environment variable. Everything else is looked up. Needs
    az (signed in) and the .NET SDK, and restarts the API.

.PARAMETER ResourceGroup
    The resource group with the API. Default: rg-recipevaultapp.

.PARAMETER NewPassword
    Only change the password of the app's role, and store it.

.EXAMPLE
    ./scripts/setup-neon.ps1
    ./scripts/setup-neon.ps1 -NewPassword
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [ValidatePattern('^[-\w._()]{1,90}$')]
    [string]$ResourceGroup = 'rg-recipevaultapp',

    [switch]$NewPassword
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$RepoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'common.ps1')
. (Join-Path $PSScriptRoot 'live-settings.ps1')
. (Join-Path $PSScriptRoot 'postgres-sql.ps1')
. (Join-Path $PSScriptRoot 'neon.ps1')

function Assert-Ready {
    <# This is the time for what was asked: the API uses the database that it needs for that. #>
    param([Parameter(Mandatory)][hashtable]$Live)
    if (-not $Live.WebAppName) { throw "There is no API in $ResourceGroup yet. Run ./scripts/provision-azure.ps1 -Database Postgres instead." }
    if ($NewPassword) {
        if ($Live.DatabaseProvider -cne 'Postgres') { throw 'The API does not use PostgreSQL, so there is no password to change. Nothing was changed.' }
    } elseif ($Live.DatabaseProvider -ceq 'Postgres') {
        throw 'The API uses PostgreSQL already. For a new password add -NewPassword. Nothing was changed.'
    } elseif (-not $Live.ProviderNamed) {
        # The API would not start with a connection and without this.
        throw 'Database__Provider is not set on the API. Run ./scripts/provision-azure.ps1 first, which sets it to Cosmos. Nothing was changed.'
    }
}

Write-Step $($NewPassword ? 'A new password for the app''s role' : 'An empty database for the app')
if (-not (Get-Command az -ErrorAction Ignore)) { throw 'az is not installed.' }
$live = Get-LiveSettings -ResourceGroup $ResourceGroup
Assert-Ready $live
$action = if ($NewPassword) { 'give the app''s role a new password, which takes the API offline for a few minutes' } else { 'set the database up and store its connection, which restarts the API' }
if ($WhatIfPreference) {
    $null = $PSCmdlet.ShouldProcess($live.WebAppName, $action)
    return
}

try {
    $given = Get-DatabaseInput -RepoRoot $RepoRoot -Key:(-not $NewPassword -and -not $live.BackupPublicKey) -Line:(-not $NewPassword)
    if (-not $NewPassword -and (Get-DocumentCount $given.Owner) -gt 0) {
        throw 'The database holds documents already. Nothing was changed in it.'
    }
    if (-not $PSCmdlet.ShouldProcess($live.WebAppName, $action)) { return }

    # Read again: the questions can wait for minutes, and the API may have been switched meanwhile.
    $live = Get-LiveSettings -ResourceGroup $ResourceGroup
    Assert-Ready $live
    if ($NewPassword) {
        # Said before the change as well: after Ctrl+C there is no message.
        $offline = 'The API may have NO database now. Run this script again with -NewPassword, with the owner''s line ready.'
        Write-Warning "From here on, if this script stops before it says 'stored': $offline"
        try {
            $connection = Set-AppPassword $live.PostgresConnection
        } catch [InvalidOperationException] {
            # The role's rights are wrong. That was found before the change, and the owner's line would not help.
            throw
        } catch {
            try {
                # Somebody else may have changed the password, or the last run stopped before it was stored. The owner can still change it.
                Write-Warning "$($_.Exception.Message) With the line of the database's owner it can still be done."
                $connection = Set-AppPassword (Get-NeonConnection (Read-NeonLine) -Like $live.PostgresConnection)
            } catch {
                throw "$($_.Exception.Message) $offline"
            }
        }
    } else {
        $connection = Initialize-Database -Owner $given.Owner -RepoRoot $RepoRoot
    }
    Write-Ok 'done in the database; the app''s role can sign in'

    Write-Step 'Storing the connection in Azure, and waiting until the API is well (three to eight minutes)'
    try {
        Set-LiveDatabaseSetting -ResourceGroup $ResourceGroup -Live $live -Connection $connection -PublicKey $given.PublicKey
    } catch {
        $state = if ($NewPassword) { 'The API has NO database until this is done.' } else { 'The API goes on with Cosmos DB.' }
        throw "$($_.Exception.Message) $state Run this script again."
    }
    if (-not (Wait-Healthy -ResourceGroup $ResourceGroup -Live $live)) {
        throw 'Stored, but the API has not said for long enough that it is well. Look at /api/health and the log (az webapp log tail).'
    }
    Write-Ok "stored. The API is well, on $($live.DatabaseProvider)"
} finally {
    # What was pasted a second time while the script was busy. The shell would else run it, and keep it in its history.
    Clear-TypedInput
}

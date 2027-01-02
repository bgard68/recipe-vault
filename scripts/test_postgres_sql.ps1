#Requires -Version 7.4
<#
.SYNOPSIS
    Tests postgres-sql.ps1, and the key tool as neon.ps1 uses it, with the real driver against a real PostgreSQL.

.DESCRIPTION
    Starts a PostgreSQL 18 in a container of its own and removes it at the end. It listens on 127.0.0.1 only,
    on a port Docker picks, with a password made for this run, and its data is in memory. Nothing reaches
    Neon or Azure. Needs Docker and the .NET SDK, and fails without them: a skipped test would look passed.

    Not covered: Neon itself, and TLS with a checked certificate. The database's owner here may make roles and
    is no superuser, as at Neon, but it is not Neon's own.

.PARAMETER Container
    The container's name. When there is one of that name already, it is left alone and the test fails.

.EXAMPLE
    pwsh -NoProfile -File scripts/test_postgres_sql.ps1
#>
param([ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,60}$')][string]$Container = 'rv-pg-prov')

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$RepoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'common.ps1')
. (Join-Path $PSScriptRoot 'postgres-sql.ps1')
. (Join-Path $PSScriptRoot 'neon.ps1')

$script:Passed = 0; $script:Failed = 0
function Check([string]$Name, [bool]$Ok, [string]$Detail = '') {
    if ($Ok) { $script:Passed++; return }
    $script:Failed++
    Write-Host "FAIL  $Name`n      $Detail"
}
# What a block throws, '' when nothing. The checks compare it.
function Get-Message([scriptblock]$Code) { try { $null = & $Code; '' } catch { $_.Exception.Message } }
function Get-Value([string]$Connection, [string]$Sql) {
    $database = Open-Database 'The test' $Connection
    try { Invoke-Sql 'The test' $database $Sql } finally { $database.Dispose() }
}

# The same image as postgres-tests.sh, read from there so that the two cannot drift.
$image = [regex]::Match([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'postgres-tests.sh')), "(?m)^IMAGE='([^']+)'").Groups[1].Value
if ($image -notlike 'postgres:18@sha256:*') { throw "No image of PostgreSQL 18 found in postgres-tests.sh, but '$image'." }
$work = Join-Path ([IO.Path]::GetTempPath()) "rv-postgres-sql-test-$([guid]::NewGuid().ToString('N'))"
$id = ''
$passwordBefore = $env:POSTGRES_PASSWORD
try {
    $null = New-Item -ItemType Directory $work
    $tool = Import-DatabaseTool -RepoRoot $RepoRoot -Folder $work
    Check 'the key tool is built' (Test-Path -LiteralPath $tool) $tool

    # Through the environment, so the password is in no command line.
    $env:POSTGRES_PASSWORD = [Security.Cryptography.RandomNumberGenerator]::GetHexString(40)
    $id = Invoke-Native docker run --detach --name $Container --env POSTGRES_PASSWORD --publish '127.0.0.1::5432' --tmpfs /var/lib/postgresql $image
    $port = ((Invoke-Native docker port $id 5432/tcp) -split "`n")[0].Trim().Split(':')[-1]
    $admin = "Host=127.0.0.1;Port=$port;Database=postgres;Username=postgres;Password=$env:POSTGRES_PASSWORD;SSL Mode=Disable"
    $until = [DateTime]::UtcNow.AddSeconds(60)
    while ($true) {
        try {
            $null = Get-Value $admin 'SELECT 1'
            break
        } catch {
            # Expected while the server starts. After a minute it is a failure.
            if ([DateTime]::UtcNow -gt $until) { throw }
            Start-Sleep -Milliseconds 500
        }
    }
    $null = Get-Value $admin "CREATE ROLE neondb_owner LOGIN CREATEROLE PASSWORD 'made-up-owner'"
    $null = Get-Value $admin 'CREATE DATABASE recipevault OWNER neondb_owner'
    $owner = "Host=127.0.0.1;Port=$port;Database=recipevault;Username=neondb_owner;Password=made-up-owner;SSL Mode=Disable"

    Check 'no table, no documents' ((Get-DocumentCount $owner) -eq 0)
    $first = Initialize-Database -Owner $owner -RepoRoot $RepoRoot
    $read = [Npgsql.NpgsqlConnectionStringBuilder]::new($first)
    $detail = "$($read.Username) $($read.Host) $($read.Port) $($read.Database) $($read.SslMode)"
    Check 'the app''s role, and the rest as the owner''s' ($detail -ceq "recipevault_app 127.0.0.1 $port recipevault Disable") $detail
    Check 'a password of 40 letters and digits' ($read.Password -cmatch '\A[A-Za-z0-9]{40}\z')
    $null = Get-Value $first "INSERT INTO recipevault.documents (partition, id, doc_type, body, version, updated_at) VALUES ('u', 'r1', 'recipe', '{}', 'v', now())"
    Check 'the app can save, and the owner counts it' ((Get-DocumentCount $owner) -eq 1)
    $message = Get-Message { Get-Value $first 'CREATE TABLE recipevault.t (a int)' }
    Check 'the app can make no table' ($message -like '*SQLSTATE 42501*') $message

    $again = Initialize-Database -Owner $owner -RepoRoot $RepoRoot
    Check 'a second run keeps the documents' ((Get-DocumentCount $owner) -eq 1)
    Check 'and makes another password' ($again -cne $first)
    $message = Get-Message { Get-Value $first 'SELECT 1' }
    Check 'the first password is over' ($message -ceq 'The test could not sign in to the database (SQLSTATE 28P01).') $message

    # Somebody who is signed in as the app while its password is changed.
    $intruder = Open-Database 'The test' $again
    try {
        $own = Set-AppPassword $again
        Check 'the app''s role changes its own password' ((Get-Value $own 'SELECT current_user::text') -ceq 'recipevault_app')
        $message = Get-Message { Get-Value $again 'SELECT 1' }
        Check 'the old one is over' ($message -like '*SQLSTATE 28P01*') $message
        $message = Get-Message { Invoke-Sql 'The test' $intruder 'SELECT 1' }
        Check 'whoever was signed in is thrown out' ($message -like 'The test did not work (*') $message
        Check 'the documents are there' ((Get-Value $own 'SELECT count(*) FROM recipevault.documents') -eq 1)
    } finally {
        $intruder.Dispose()
    }
    $byOwner = Set-AppPassword $owner
    Check 'the owner changes it too' ((Get-Value $byOwner 'SELECT current_user::text') -ceq 'recipevault_app')

    $null = Get-Value $owner 'GRANT CREATE ON SCHEMA recipevault TO recipevault_app'
    $wrong = @{ Name = 'may make tables'; Sql = 'SELECT 1' }, @{ Name = 'may empty the table'; Sql = 'REVOKE CREATE ON SCHEMA recipevault FROM recipevault_app; GRANT TRUNCATE ON recipevault.documents TO recipevault_app' },
        @{ Name = 'may not save'; Sql = 'REVOKE TRUNCATE, INSERT ON recipevault.documents FROM recipevault_app' }
    foreach ($right in $wrong) {
        $null = Get-Value $owner $right.Sql
        foreach ($as in $byOwner, $owner) {
            $message = Get-Message { Set-AppPassword $as }
            Check "refused, with what to do: $($right.Name)" ($message -like '*Nothing was changed. Run app-role.sql as the owner*') $message
            $message = Get-Message { Get-Value $byOwner 'SELECT 1' }
            Check "and the password still works: $($right.Name)" ($message -ceq '') $message
        }
    }
    Check 'setting it up again takes the right back' ('' -ceq (Get-Message { Initialize-Database -Owner $owner -RepoRoot $RepoRoot }))
    $message = Get-Message { Get-DocumentCount $owner.Replace('made-up-owner', 'made-up-wrong') }
    Check 'a refused sign-in, by its code only' ($message -ceq 'The database''s owner could not sign in to the database (SQLSTATE 28P01).') $message

    # The connection that neon.ps1 builds, as the app's own driver reads it.
    # {Password} keeps the made-up address from looking like a real one to the secret scan (.gitleaks.toml).
    $madeUpPassword = 'a%3Bb%22c%27%3D%20d'
    $line = 'postgresql://neondb_owner:{Password}@ep-made-up-123456.us-east-2.aws.neon.tech/recipevault?sslmode=require'.Replace('{Password}', $madeUpPassword)
    $read = [Npgsql.NpgsqlConnectionStringBuilder]::new((Get-NeonConnection $line))
    Check 'the driver reads it as it was meant' ($read.Password -ceq 'a;b"c''= d' -and $read.Username -ceq 'neondb_owner' -and $read.Database -ceq 'recipevault' -and
        "$($read.SslMode) $($read.ChannelBinding)" -ceq 'VerifyFull Require') "$($read.SslMode) $($read.ChannelBinding)"

    # The key tool, with the passphrase from a file because there is nobody to ask.
    [IO.File]::WriteAllText((Join-Path $work 'passphrase.txt'), 'made-up passphrase of a test')
    $key = Invoke-Native dotnet $tool new-key --out (Join-Path $work 'recipevault-backup-key.pem') --passphrase-file (Join-Path $work 'passphrase.txt')
    [IO.File]::WriteAllText((Join-Path $work 'recipevault-backup-public-key.txt'), $key)
    Check 'the key that is there is used, and is taken for a public key' ((Get-BackupPublicKey $tool -Folder $work) -ceq $key.Trim()) $key
} finally {
    $env:POSTGRES_PASSWORD = $passwordBefore
    try {
        if ($id) { Invoke-Native docker rm --force $id | Out-Null }
    } finally {
        if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    }
}

Write-Host "$script:Passed checks passed, $script:Failed failed"
if ($script:Failed -gt 0) { exit 1 }

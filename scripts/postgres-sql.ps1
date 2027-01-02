# The SQL side of setting PostgreSQL up. Dot-source it after common.ps1. It defines functions only and
# changes nothing when run. It uses the database driver of the app itself (Npgsql), built from this
# repository, so nothing has to be installed but the .NET SDK. No message here quotes a connection.

$AppRole = 'recipevault_app' # as app-role.sql names it

function Import-DatabaseTool {
    <#
        Builds the key tool (server/tools/RecipeVault.Restore) into $Folder, loads the database driver that
        comes with it, and returns the tool's path.
    #>
    param([Parameter(Mandatory)][string]$RepoRoot, [Parameter(Mandatory)][string]$Folder)
    $needed = [version]([xml](Get-Content -Raw (Join-Path $RepoRoot 'server/Directory.Build.props'))).SelectSingleNode('//TargetFramework').InnerText.Substring(3)
    if ([Environment]::Version.Major -lt $needed.Major) {
        throw "The database driver needs .NET $($needed.Major), and this PowerShell runs on .NET $([Environment]::Version.Major). Install the newest PowerShell 7."
    }
    $program = Join-Path $Folder 'program'
    Invoke-Native dotnet build (Join-Path $RepoRoot 'server/tools/RecipeVault.Restore') --configuration Release --output $program `
        --artifacts-path (Join-Path $Folder 'build') --disable-build-servers '-p:UseSharedCompilation=false' --nologo | Out-Null
    if (-not ('Npgsql.NpgsqlConnection' -as [type])) {
        # From memory, so that no file of the folder stays in use.
        $null = [System.Reflection.Assembly]::Load([System.IO.File]::ReadAllBytes((Join-Path $program 'Npgsql.dll')))
    }
    Join-Path $program 'RecipeVault.Restore.dll'
}

function Get-FailureCode {
    <# What went wrong, without the server's or the driver's own words, which can quote a value. #>
    param([Parameter(Mandatory)][System.Management.Automation.ErrorRecord]$ErrorRecord)
    $cause = $ErrorRecord.Exception.GetBaseException()
    if ($cause -is [Npgsql.PostgresException]) { "SQLSTATE $($cause.SqlState)" } else { $cause.GetType().Name }
}

function Open-Database {
    param([Parameter(Mandatory)][string]$Who, [Parameter(Mandatory)][string]$Connection)
    $settings = [Npgsql.NpgsqlConnectionStringBuilder]::new($Connection)
    $settings.Pooling = $false
    $settings.Timeout = 30
    $database = [Npgsql.NpgsqlConnection]::new($settings.ConnectionString)
    try {
        $database.Open()
    } catch {
        $database.Dispose()
        throw "$Who could not sign in to the database ($(Get-FailureCode $_))."
    }
    $database
}

function Invoke-Sql {
    <# Runs $Sql and returns the first value of its answer. #>
    param([Parameter(Mandatory)][string]$What, [Parameter(Mandatory)][object]$Database, [Parameter(Mandatory)][string]$Sql)
    $command = [Npgsql.NpgsqlCommand]::new($Sql, $Database)
    try {
        $command.ExecuteScalar()
    } catch {
        throw "$What did not work ($(Get-FailureCode $_))."
    } finally {
        $command.Dispose()
    }
}

function Get-DocumentCount {
    <# How many documents the database holds already. 0 also when it has no table yet. #>
    param([Parameter(Mandatory)][string]$Owner)
    $database = Open-Database 'The database''s owner' $Owner
    try {
        if (-not (Invoke-Sql 'Looking for the table' $database "SELECT to_regclass('recipevault.documents') IS NOT NULL")) { return 0 }
        Invoke-Sql 'Counting the documents' $database 'SELECT count(*) FROM recipevault.documents'
    } finally {
        $database.Dispose()
    }
}

function Assert-AppRight {
    <#
        Stops unless the app's role has the rights of app-role.sql, no fewer and no more. Its exception is an
        InvalidOperationException, which tells the caller that this is why, and that nothing was changed.
    #>
    param([Parameter(Mandatory)][object]$Database)
    # One right a call: a list in one call asks whether the role has any of them, which suits only the last line.
    $has = 'SELECT', 'INSERT', 'UPDATE', 'DELETE' | ForEach-Object { "has_table_privilege('$AppRole', 'recipevault.documents', '$_')" }
    $ready = Invoke-Sql 'Checking the rights of the app''s role' $Database ("SELECT $($has -join ' AND ') " +
        "AND has_schema_privilege('$AppRole', 'recipevault', 'USAGE') AND NOT has_schema_privilege('$AppRole', 'recipevault', 'CREATE') " +
        "AND NOT has_table_privilege('$AppRole', 'recipevault.documents', 'TRUNCATE, REFERENCES, TRIGGER')")
    if (-not $ready) {
        throw [InvalidOperationException]::new('The app''s role does not have the rights it should have, so its password was left as it is. Nothing was changed. ' +
            'Run app-role.sql as the owner of the database (docs/NEON-SETUP.md), which puts them right, and then this script again.')
    }
}

function Set-AppPassword {
    <#
        Gives the app's role a new random password and returns the app's connection with it, tried out.
        $Connection is the owner's, or the app's own: a role may change its own password. Whoever is still
        signed in as the app is thrown out, because a new password alone does not end their connection.
        The rights are checked first: after the change, a stop would lose the only password that works.
    #>
    param([Parameter(Mandatory)][string]$Connection)
    # Letters and digits only, so it needs no quoting here or in the connection string.
    $password = [System.Security.Cryptography.RandomNumberGenerator]::GetString('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', 40)
    $app = [Npgsql.NpgsqlConnectionStringBuilder]::new($Connection)
    # Only the owner may also say that the role can sign in.
    $login = if ($app.Username -cne $AppRole) { 'LOGIN ' } else { '' }
    $database = Open-Database 'The role that changes the password' $Connection
    try {
        Assert-AppRight $database
        $null = Invoke-Sql 'Giving the app''s role its password' $database "ALTER ROLE $AppRole ${login}PASSWORD '$password'"
    } finally {
        $database.Dispose()
    }
    $app.Username = $AppRole
    $app.Password = $password
    $database = Open-Database 'The app''s role' $app.ConnectionString
    try {
        $null = Invoke-Sql 'Ending the app''s other connections' $database ('SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity ' +
            'WHERE usename = current_user AND pid <> pg_backend_pid()')
    } finally {
        $database.Dispose()
    }
    $app.ConnectionString
}

function Initialize-Database {
    <# Makes the table and the app's role. Safe to run again: it changes no document. Returns the app's connection. #>
    param([Parameter(Mandatory)][string]$Owner, [Parameter(Mandatory)][string]$RepoRoot)
    $database = Open-Database 'The database''s owner' $Owner
    try {
        foreach ($file in 'schema.sql', 'app-role.sql') {
            $sql = [System.IO.File]::ReadAllText((Join-Path $RepoRoot 'server/src/RecipeVault.Infrastructure/Postgres/Sql' $file))
            $null = Invoke-Sql "Running $file" $database $sql
        }
    } finally {
        $database.Dispose()
    }
    Set-AppPassword $Owner
}

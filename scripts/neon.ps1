# What provision-azure.ps1 and setup-neon.ps1 share about a database at Neon: asking for its owner's line,
# the key for the backups, and storing the app's connection in Azure. Dot-source it after common.ps1,
# live-settings.ps1 and postgres-sql.ps1. It defines functions only and changes nothing when run.
#
# No secret is in an argument, a file, a log or an environment variable here.

function Assert-SafeDriver {
    <# Nothing that is set on this computer may change whom the database driver trusts. #>
    $files = @($env:APPDATA ? (Join-Path $env:APPDATA 'postgresql/root.crt') : $null; Join-Path $HOME '.postgresql/root.crt') | Where-Object { $_ }
    foreach ($file in $files) {
        if (Test-Path -LiteralPath $file) { throw "$file changes whom the database driver trusts. Move it away, then re-run. Nothing was changed." }
    }
    $variables = @(Get-ChildItem Env: | Where-Object { $_.Name -match '^(PG(SSL|PASS|OPTIONS|REQUIREAUTH|TARGETSESSION|GSS)|DOTNET_STARTUP_HOOKS$)' })
    if ($variables) { throw "These environment variables change how the database driver connects: $($variables.Name -join ', '). Open a PowerShell window without them, then re-run. Nothing was changed." }
}

function Clear-TypedInput {
    <# Throws away what was pasted and not read. The shell would else show it, run it and keep it in its history. #>
    if ([Console]::IsInputRedirected) { return }
    do {
        while ([Console]::KeyAvailable) { $null = [Console]::ReadKey($true) }
        [System.Threading.Thread]::Sleep(300)
    } while ([Console]::KeyAvailable)
}

function Read-NeonLine {
    <# Asks for the line, and leaves nothing of it in the window or the clipboard. #>
    Write-Info 'In Neon''s console: open the project, press Connect, choose the database and the role that owns it,'
    Write-Info 'switch "Connection pooling" off, press "Show password", and copy the line.'
    Clear-TypedInput
    try {
        Read-Host -MaskInput '    Paste the line (shown as stars), and press Enter'
    } finally {
        # Read-Host ends at the first Enter. The rest of several lines, or a second paste, is still waiting.
        Clear-TypedInput
        try {
            # -Confirm:$false, here and below: a script's own -Confirm would ask about it, and No would skip it.
            Set-Clipboard -Value $null -Confirm:$false
        } catch {
            # Another program can hold the clipboard, and some computers have none. It must not stop the set-up.
            Write-Warning 'The clipboard could not be emptied. Copy any other word now, so that the line is not in it.'
        }
        Write-Info 'On Windows, press the Windows key and V: if a list opens, choose "Clear all", because the line can be in it.'
    }
}

function Get-NeonConnection {
    <#
        The line from Neon's Connect window as a connection string of the owner that checks the server.
        With -Like, a connection of the app, it has to be the same database. No message quotes the line.
    #>
    param([AllowEmptyString()][string]$Line, [string]$Like)
    $address = $null
    $text = ($Line.Trim() -creplace '\Apsql\s+', '').Trim("'", '"')
    if (-not [Uri]::TryCreate($text, [UriKind]::Absolute, [ref]$address) -or $address.Scheme -cnotin 'postgresql', 'postgres') {
        throw 'That is not the line from Neon. It starts with postgresql:// . Nothing was sent.'
    }
    if ($address.Host -like '*-pooler*') {
        throw 'That is the pooled address. In Neon''s Connect window switch "Connection pooling" off, and copy again. Nothing was sent.'
    }
    if ($address.Host -cnotmatch '\Aep-[a-z0-9-]{3,60}(\.[a-z0-9-]{1,20})?\.(?<region>[a-z]{2}-[a-z]{2,20}-[1-9])\.aws\.neon\.tech\z' -or $address.Port -notin -1, 5432) {
        throw 'That is not the address of a database at Neon. Nothing was sent.'
    }
    $region = $Matches['region']
    $database = [Uri]::UnescapeDataString($address.AbsolutePath.TrimStart('/'))
    $user, $password = $address.UserInfo -split ':', 2
    $user = [Uri]::UnescapeDataString([string]$user)
    if ($database -cnotmatch '\A[A-Za-z0-9_-]{1,63}\z' -or $user -cnotmatch '\A[A-Za-z0-9_-]{1,63}\z') {
        throw 'The database or the role in that line is missing, or has a name with other signs than letters, digits, - and _. Nothing was sent.'
    }
    if ($user -ceq $AppRole) { throw "That line is for the app's own role. Choose the role that owns the database, and copy again. Nothing was sent." }
    if (-not $password -or $password -match '\A\*+\z') {
        throw 'There is no password in that line. In Neon''s Connect window choose "Show password", and copy again. Nothing was sent.'
    }
    # Anything else could ask for a weaker connection or another server. None of it would be followed.
    if (@($address.Query.TrimStart('?') -split '&' | Where-Object { $_ -and $_ -cnotin 'sslmode=require', 'sslmode=verify-full', 'channel_binding=require' })) {
        throw 'That line has options at its end that were not expected. Copy it from Neon''s Connect window again. Nothing was sent.'
    }
    if ($Like) {
        $expected = [System.Data.Common.DbConnectionStringBuilder]::new()
        # psbase: PowerShell would else take ConnectionString for one of the keys.
        $expected.psbase.ConnectionString = $Like
        if ("$($expected['Host'])" -ne $address.Host -or "$($expected['Database'])" -cne $database) { throw 'That line is for another database than the one the app uses. Nothing was sent.' }
    }
    if ($region -cne 'us-east-2') { Write-Warning "The database is in $region, and the privacy page names Ohio (us-east-2). Correct that page before anybody signs in." }
    $connection = [System.Data.Common.DbConnectionStringBuilder]::new()
    $connection.Add('Host', $address.Host)
    $connection.Add('Database', $database)
    $connection.Add('Username', $user)
    $connection.Add('Password', [Uri]::UnescapeDataString($password))
    $connection.Add('SSL Mode', 'VerifyFull')
    $connection.Add('Channel Binding', 'Require')
    $connection.psbase.ConnectionString
}

function Get-BackupPublicKey {
    <# Makes the key for the backups, or takes the public half of the one that is there. Never replaces a key. #>
    param([Parameter(Mandatory)][string]$Tool, [string]$Folder = (Join-Path $HOME 'recipevault-backup'))
    $private = Join-Path $Folder 'recipevault-backup-key.pem'
    $public = Join-Path $Folder 'recipevault-backup-public-key.txt'
    if (Test-Path -LiteralPath $private) {
        if (-not (Test-Path -LiteralPath $public)) {
            throw "There is a backup key in $Folder, but not its public half in $(Split-Path -Leaf $public). Put the line there that new-key printed. Delete nothing. Nothing was changed."
        }
        Write-Ok "the key for the backups in $Folder is used"
        $key = [System.IO.File]::ReadAllText($public)
    } else {
        $null = New-Item -ItemType Directory -Force $Folder -Confirm:$false
        Write-Info 'A new key for the backups. Think of a passphrase of at least 12 characters. It is asked twice and not shown.'
        # Its questions go to this window; only the public key is taken from it.
        $key = (& dotnet $Tool new-key --out $private) -join ''
        if ($LASTEXITCODE -ne 0) { throw 'The key for the backups was not made. Nothing else was changed.' }
        [System.IO.File]::WriteAllText($public, $key)
        Write-Ok "made in $Folder. Copy that folder to a second place, and write the passphrase down somewhere else"
    }
    if ($key.Trim() -cnotmatch '\A[A-Za-z0-9+/]{100,}={0,2}\z') { throw "What is in $public is not a public key. Nothing else was changed." }
    $key.Trim()
}

function Get-DatabaseInput {
    <#
        Everything that is needed before the first change: the driver, the key for the backups with -Key, and
        the connection of the database's owner with -Line.
    #>
    param([Parameter(Mandatory)][string]$RepoRoot, [switch]$Key, [switch]$Line)
    Assert-SafeDriver
    if (-not (Get-Command dotnet -ErrorAction Ignore)) { throw 'dotnet is not installed. Setting a PostgreSQL database up needs the .NET SDK.' }
    $work = Join-Path ([System.IO.Path]::GetTempPath()) "recipevault-setup-$([guid]::NewGuid().ToString('N'))"
    try {
        $null = New-Item -ItemType Directory $work -Confirm:$false
        Write-Info 'building the database driver and the key tool (about a minute)'
        $tool = Import-DatabaseTool -RepoRoot $RepoRoot -Folder $work
        @{
            PublicKey = if ($Key) { Get-BackupPublicKey $tool } else { '' }
            Owner     = if ($Line) { Get-NeonConnection (Read-NeonLine) } else { '' }
        }
    } finally {
        if (Test-Path -LiteralPath $work) {
            try {
                Remove-Item -LiteralPath $work -Recurse -Force -Confirm:$false
            } catch {
                # A file can still be in use for a moment. It holds only programs built from the public source, so it is only told.
                Write-Warning "This folder could not be deleted whole. You can delete it by hand: $work"
            }
        }
    }
}

function Set-LiveDatabaseSetting {
    <# Stores the connection, and the key for the backups when there is a new one, and reads them back. #>
    param([Parameter(Mandatory)][string]$ResourceGroup, [Parameter(Mandatory)][hashtable]$Live, [Parameter(Mandatory)][string]$Connection, [string]$PublicKey)
    $settings = @(@{ name = $Live.PostgresSetting; value = $Connection; slotSetting = $false })
    if ($PublicKey) { $settings += @{ name = 'Backup__PublicKey'; value = $PublicKey; slotSetting = $false } }
    $hidden = @(Get-HiddenConnectionPart $Connection) + @(Get-HiddenSetting $Live)
    try {
        # Through standard input (@-). Only these change; az sends the others back as they are.
        Invoke-Native -InputText (ConvertTo-Json -Compress -InputObject $settings) az webapp config appsettings set --resource-group $ResourceGroup `
            --name $Live.WebAppName --settings '@-' --output none | Out-Null
        $now = Get-LiveSettings -ResourceGroup $ResourceGroup
    } catch {
        # Azure's message can quote what was sent.
        throw (Hide-Text $_.Exception.Message $hidden)
    }
    if ($now.PostgresConnection -cne $Connection -or ($PublicKey -and $now.BackupPublicKey -cne $PublicKey)) {
        throw "The settings were sent, but reading them back gave something else. Check $($Live.PostgresSetting) on $($Live.WebAppName) in the portal."
    }
}

function Wait-Healthy {
    <# True once the app has said for two minutes on end that it is well, so that it is not the old process that answers. #>
    param([Parameter(Mandatory)][string]$ResourceGroup, [Parameter(Mandatory)][hashtable]$Live)
    $site = Invoke-Native az webapp show --resource-group $ResourceGroup --name $Live.WebAppName --query defaultHostName --output tsv
    if ($site -cnotmatch '\A[a-z0-9.-]+\.azurewebsites\.net\z') { throw "Azure did not give the address of $($Live.WebAppName), so its health is not known. Look at /api/health yourself." }
    $inARow = 0
    foreach ($try in 1..24) {
        Start-Sleep -Seconds 20
        $isWell = $false
        try {
            $answer = Invoke-WebRequest "https://$site/api/health" -TimeoutSec 60
            # Azure's own pages can come with a 200 too, and are not JSON.
            $isWell = "$($answer.Headers['Content-Type'])" -like 'application/json*' -and "$($answer.Headers['X-Store-Check'])" -eq 'ok' -and
                ($answer.Content | ConvertFrom-Json).storage -eq $Live.DatabaseProvider
        } catch [System.Net.Http.HttpRequestException], [System.Threading.Tasks.TaskCanceledException] {
            # Expected while the app restarts: no answer yet, or an error page. Asked again until the time is up.
            Write-Verbose "try ${try}: $($_.Exception.GetType().Name)"
        }
        $inARow = $isWell ? $inARow + 1 : 0
        if ($inARow -eq 6) { return $true }
    }
    $false
}

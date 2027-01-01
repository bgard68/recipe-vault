# The app settings that the live API has now, which a deployment has to send again to keep.
# Dot-source it after common.ps1. It defines functions and $NothingLive only and changes nothing when run.

# What Get-LiveSettings returns when there is no API yet.
$NothingLive = @{
    WebAppName = ''; Authority = ''; ReportEmail = ''; Enabled = $true; BlockedLinks = ''
    PublishingOwner = ''; PublishingOwnerSetting = 'Publishing__OwnerUserId'
    DeletedRecipes = $true
    DatabaseProvider = 'Cosmos'; PostgresConnection = ''; BackupPublicKey = ''
    CosmosContainer = 'Recipes'
}

function Get-LiveCosmosContainer {
    <#
        The Cosmos DB container the API uses now, from the settings Azure returned. As the API reads it
        (CosmosOptions.cs): Recipes when the setting is missing or blank, without spaces around it, and
        case counts. Only plain names are taken, which is less than Cosmos DB allows. Anything else
        stops, because deploying another name would move the API to other data. No message quotes it.
    #>
    param([Parameter(Mandatory)][AllowNull()][AllowEmptyCollection()][object[]]$Settings)
    $containers = @($Settings | Where-Object { ($_.name -replace ':', '__') -eq 'Cosmos__ContainerId' })
    if ($containers.Count -gt 1) {
        throw 'The API has the Cosmos__ContainerId setting twice, with its name written in two ways. Remove one in the portal, then re-run.'
    }
    $container = if ($containers) { ([string]$containers[0].value).Trim() } else { '' }
    if (-not $container) { return 'Recipes' }
    if ($container -cnotmatch '\A[A-Za-z0-9][A-Za-z0-9_-]{0,254}\z') {
        throw 'Cosmos__ContainerId on the API is not a plain container name (letters, digits, - and _). Correct it in the portal, then re-run. Nothing was deployed.'
    }
    $container
}

function Get-LiveDatabase {
    <#
        Which database the API uses now, and its PostgreSQL connection string ('' when none), from the
        settings Azure returned. Read as the API reads them (DatabaseSelection.cs): without
        Database__Provider it is Cosmos, as long as there is no PostgreSQL connection. Anything unclear
        stops, because deploying a wrong guess would move the API to another database. No message here
        quotes a value.
    #>
    param([Parameter(Mandatory)][AllowNull()][AllowEmptyCollection()][object[]]$Settings)
    $providers = @($Settings | Where-Object { ($_.name -replace ':', '__') -eq 'Database__Provider' })
    $connections = @($Settings | Where-Object { ($_.name -replace ':', '__') -eq 'Postgres__ConnectionString' })
    if ($providers.Count -gt 1 -or $connections.Count -gt 1) {
        throw 'The API has a Database or Postgres setting twice, with its name written in two ways. Remove one in the portal, then re-run.'
    }
    $provider = if ($providers) { ([string]$providers[0].value).Trim() } else { '' }
    $connection = if ($connections) { [string]$connections[0].value } else { '' }
    $hasConnection = -not [string]::IsNullOrWhiteSpace($connection)
    if (-not $provider) {
        if ($hasConnection) {
            throw 'The API has Postgres__ConnectionString but no Database__Provider, so the database it uses is not known. Set Database__Provider to Postgres or Cosmos in the portal, then re-run. Nothing was deployed.'
        }
        $provider = 'Cosmos'
    }
    $known = @('Cosmos', 'Postgres' | Where-Object { $_ -eq $provider })
    if (-not $known) {
        throw 'Database__Provider on the API is neither Cosmos nor Postgres. Correct it in the portal, then re-run. Nothing was deployed.'
    }
    if ($known[0] -eq 'Postgres' -and -not $hasConnection) {
        throw 'The API uses Postgres, but Azure gave no Postgres__ConnectionString, and deploying without it would stop the API. Set it in the portal, then re-run. Nothing was deployed.'
    }
    @{ Provider = $known[0]; Connection = $connection }
}

function Get-LiveSettings {
    <#
        The sharing and publishing settings the API has now: the report address ('' when none), the
        hashes of the blocked links as they are written there ('' when none), whether sharing is
        enabled, which is true only when the setting is missing or says true, as the API reads it, and
        the user ID of the account that may publish recipes ('' when none). Also the web app's name
        ('' when there is none yet), the sign-in authority it trusts, its database
        (Get-LiveDatabase), its Cosmos DB container (Get-LiveCosmosContainer) and the public key its
        backups are encrypted to ('' when it makes none).
        A failed or empty read stops the script: deploying without these values would clear the
        address, end a pause, open the blocked links again, turn public recipes or the backups off,
        or take the API to another database or container.
    #>
    param([Parameter(Mandatory)][string]$ResourceGroup)
    $live = $NothingLive.Clone()
    $json = Invoke-Native az webapp list --resource-group $ResourceGroup --query '[].name' --output json
    if (-not $json) { throw "Azure did not say which web apps are in $ResourceGroup. Nothing was deployed; re-run." }
    $names = @($json | ConvertFrom-Json | Where-Object { $_ })

    # A new install only when there is no web app at all: taking an API with an unexpected name for
    # one would clear its settings.
    if ($names.Count -eq 0) { return $live }
    if ($names.Count -gt 1) { $names = @($names | Where-Object { $_ -like '*-api-*' }) }
    if ($names.Count -ne 1) { throw "Cannot tell which web app in $ResourceGroup is the API, to keep its sharing and publishing settings. Nothing was deployed." }
    # What is in the settings is not known yet, so nothing that could quote them is shown.
    try {
        $json = Invoke-Native az webapp config appsettings list --resource-group $ResourceGroup --name $names[0] --output json
    } catch {
        throw "$(($_.Exception.Message -split '\r?\n')[0].TrimEnd(':')). Azure's message is left out here, because it can quote a setting. " +
            "To see it: az webapp config appsettings list --resource-group '$ResourceGroup' --name $($names[0]) --query '[].name'"
    }
    if (-not $json) { throw "Azure did not return the settings of $($names[0]). Nothing was deployed; re-run." }
    try { $settings = $json | ConvertFrom-Json } catch { throw "Azure's answer about the settings of $($names[0]) is not JSON." }

    # az hides values as null in some commands. A deployed API always has a setting with a value.
    if ($settings -and -not ($settings | Where-Object { $_.value })) {
        throw "Azure returned the settings of $($names[0]) without their values. Nothing was deployed."
    }

    # Names as the API reads them: ':' means the same as '__', and case does not matter (nor to -eq).
    $emails = @($settings | Where-Object { ($_.name -replace ':', '__') -eq 'Sharing__ReportEmail' })
    $switches = @($settings | Where-Object { ($_.name -replace ':', '__') -eq 'Sharing__Enabled' })
    $blocked = @($settings | Where-Object { ($_.name -replace ':', '__') -eq 'Sharing__BlockedLinks' })
    $owners = @($settings | Where-Object { ($_.name -replace ':', '__') -eq 'Publishing__OwnerUserId' })
    if ($emails.Count -gt 1 -or $switches.Count -gt 1 -or $blocked.Count -gt 1 -or $owners.Count -gt 1) {
        throw 'The API has a Sharing or Publishing setting twice, with its name written in two ways. Remove one in the portal, then re-run.'
    }
    # The template would drop these, and the links in them would open again.
    if ($settings | Where-Object { ($_.name -replace ':', '__') -like 'Sharing__BlockedLinks__*' }) {
        throw 'The API has Sharing__BlockedLinks in numbered parts. Put all the hashes in one Sharing__BlockedLinks, separated by commas, then re-run.'
    }
    if ($emails) { $live.ReportEmail = [string]$emails[0].value }
    if ($switches) { $live.Enabled = ([string]$switches[0].value).Trim() -eq 'true' }
    if ($blocked) { $live.BlockedLinks = [string]$blocked[0].value }
    if ($owners) {
        $live.PublishingOwner = [string]$owners[0].value
        $live.PublishingOwnerSetting = [string]$owners[0].name
    }
    # Whether deleted recipes are kept: as for sharing, on when the setting is missing or says true.
    $deleted = @($settings | Where-Object { ($_.name -replace ':', '__') -eq 'DeletedRecipes__Enabled' })
    if ($deleted.Count -gt 1) {
        throw 'The API has the DeletedRecipes__Enabled setting twice, with its name written in two ways. Remove one in the portal, then re-run.'
    }
    if ($deleted) { $live.DeletedRecipes = ([string]$deleted[0].value).Trim() -eq 'true' }
    $database = Get-LiveDatabase $settings
    $live.DatabaseProvider = $database.Provider
    $live.PostgresConnection = $database.Connection
    $live.CosmosContainer = Get-LiveCosmosContainer $settings
    $keys = @($settings | Where-Object { ($_.name -replace ':', '__') -eq 'Backup__PublicKey' })
    if ($keys.Count -gt 1) {
        throw 'The API has the Backup__PublicKey setting twice, with its name written in two ways. Remove one in the portal, then re-run.'
    }
    if ($keys) { $live.BackupPublicKey = ([string]$keys[0].value).Trim() }
    $authorities = @($settings | Where-Object { ($_.name -replace ':', '__') -eq 'Entra__Authority' })
    if ($authorities.Count -eq 1) { $live.Authority = [string]$authorities[0].value }
    $live.WebAppName = [string]$names[0]
    $live
}

function Update-LiveSettings {
    <#
        The settings as they are now. A prompt can wait for minutes, and a link blocked or a pause set
        meanwhile would be undone by deploying what was read before it. With -OwnerConfirmed, stops when
        the site or its owner setting is not the one that the operator was asked about.
    #>
    param([Parameter(Mandatory)][string]$ResourceGroup, [Parameter(Mandatory)][hashtable]$Before, [switch]$OwnerConfirmed)
    $now = Get-LiveSettings -ResourceGroup $ResourceGroup
    if ($OwnerConfirmed) {
        foreach ($key in 'WebAppName', 'Authority', 'PublishingOwner') {
            if ($now[$key] -cne $Before[$key]) {
                throw 'The site, or who may make recipes public, was changed while this script waited. No setting was changed by it; re-run.'
            }
        }
    }
    $now
}

function Get-HiddenSetting {
    <# The values in $Live that no output may show. Azure can quote one blocked link of the list. #>
    param([Parameter(Mandatory)][hashtable]$Live)
    $Live.ReportEmail
    $Live.PublishingOwner
    $Live.BlockedLinks
    $Live.BlockedLinks -split '[,\s]+' | Where-Object { $_.Length -ge 8 }
    Get-HiddenConnectionPart $Live.PostgresConnection
}

function Get-HiddenConnectionPart {
    <#
        The PostgreSQL connection string and the password in it, each also as JSON writes it, for
        output that may quote either. The password is found in both forms it can be pasted in, also
        in the address form that the API refuses.
    #>
    param([AllowEmptyString()][string]$Connection)
    if ([string]::IsNullOrWhiteSpace($Connection)) { return }
    $found = [regex]::Matches($Connection, '(?i)(?:\A|;)\s*(?:password|pwd|psw)\s*=\s*(?:"(?<p>(?:[^"]|"")*)"|''(?<p>(?:[^'']|'''')*)''|(?<p>[^;]*))') +
        [regex]::Matches($Connection, '://[^:/@]*:(?<p>[^@]*)@')
    foreach ($value in @($Connection, $Connection.Trim()) + @($found | ForEach-Object { $_.Groups['p'].Value.Trim() })) {
        if (-not $value) { continue }
        $value
        $json = ConvertTo-Json $value
        $json.Substring(1, $json.Length - 2)
    }
}

function Hide-Text {
    <# $Text with every value in $Values replaced, for output that may quote a setting. #>
    param([AllowEmptyString()][string]$Text, [string[]]$Values)
    foreach ($value in $Values | Where-Object { $_ }) {
        $Text = $Text.Replace($value, '<hidden setting>', [StringComparison]::OrdinalIgnoreCase)
    }
    $Text
}

# The app settings that the live API has now, which a deployment has to send again to keep.
# Dot-source it after common.ps1. It defines functions, $NothingLive and the names of the settings that
# main.bicep sends, and changes nothing when run.

# What Get-LiveSettings returns when there is no API yet.
$NothingLive = @{
    WebAppName = ''; Authority = ''; ClientId = ''; ReportEmail = ''; Enabled = $true; BlockedLinks = ''
    PublishingOwner = ''; PublishingOwnerSetting = 'Publishing__OwnerUserId'
    DeletedRecipes = $true
    DatabaseProvider = 'Cosmos'; PostgresConnection = ''; BackupPublicKey = ''
    ProviderNamed = $false; DatabaseKnown = $false; PostgresSetting = 'Postgres__ConnectionString'
    CosmosContainer = 'Recipes'; CosmosEndpoint = ''
    Names = @(); Other = [ordered]@{}; Fixed = @{}
}

# The app settings that infra/main.bicep sends itself (the test compares the two). A deployment replaces all
# settings, so every other one that the API has must be handed to it, or it is gone.
$TemplateSettings = @('WEBSITE_RUN_FROM_PACKAGE', 'Database__Provider', 'Postgres__ConnectionString', 'Backup__PublicKey',
    'Entra__Authority', 'Entra__ClientId', 'Entra__ApiAudience', 'Entra__RequiredScope', 'Cors__AllowedOrigins__0',
    'Sharing__ReportEmail', 'Sharing__Enabled', 'Sharing__BlockedLinks', 'DeletedRecipes__Enabled', 'Publishing__OwnerUserId')
$CosmosSettings = @('Cosmos__Endpoint', 'Cosmos__DatabaseId', 'Cosmos__ContainerId')
$MonitoringSettings = @('APPLICATIONINSIGHTS_CONNECTION_STRING', 'APPLICATIONINSIGHTS_AUTHENTICATION_STRING')
# Of these the template decides the value, whatever the API has now. The test compares the two defaults with it.
$FixedSettings = @('Entra__ApiAudience', 'Entra__RequiredScope', 'Cors__AllowedOrigins__0')
$TemplateScope = 'recipes.access'
$TemplatePlanSize = 'F1'

function ConvertFrom-SettingsJson {
    <#
        Azure's list of app settings, every value exactly as it is written there. Not ConvertFrom-Json: that
        turns a value that looks like a date into one, and the API would get it back in another form.
    #>
    param([Parameter(Mandatory)][string]$Json)
    $document = [System.Text.Json.JsonDocument]::Parse($Json)
    try {
        foreach ($setting in $document.RootElement.EnumerateArray()) {
            $value = [System.Text.Json.JsonElement]::new()
            $isThere = $setting.TryGetProperty('value', [ref]$value) -and $value.ValueKind -ne 'Null'
            [pscustomobject]@{ name = $setting.GetProperty('name').GetString(); value = if ($isThere) { $value.ToString() } else { $null } }
        }
    } finally {
        $document.Dispose()
    }
}

function Resolve-Database {
    <#
        The database to deploy with: the one the API uses, whatever -Database says, or the chosen one when
        there is no API that names it. Stops instead of moving an API to another database, and instead of
        guessing when an account with older data is there.
    #>
    param([Parameter(Mandatory)][hashtable]$Live, [AllowEmptyString()][string]$Chosen, [Parameter(Mandatory)][bool]$HasCosmos)
    $choice = [string](@('Cosmos', 'Postgres') -eq $Chosen)
    if ($Live.DatabaseKnown) {
        if ($choice -and $choice -cne $Live.DatabaseProvider) {
            throw "The API uses $($Live.DatabaseProvider), and this script never moves it to another database: the recipes would not come along. See docs/setup.md, Choose the database. Nothing was deployed."
        }
        return $Live.DatabaseProvider
    }
    if ($choice) { return $choice }
    if ($HasCosmos) {
        throw 'There is a Cosmos DB account, but no API that says which database it uses, so the account may hold old data only. ' +
            'Say which one: -Database Postgres, or -Database Cosmos to go on with what that account holds. Nothing was deployed.'
    }
    'Cosmos'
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
    @{
        Provider = $known[0]; Connection = $connection
        Named    = $providers.Count -eq 1 -and -not [string]::IsNullOrWhiteSpace($providers[0].value)
        Setting  = if ($connections) { [string]$connections[0].name } else { 'Postgres__ConnectionString' }
    }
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
    try { $settings = @(ConvertFrom-SettingsJson $json) } catch { throw "Azure's answer about the settings of $($names[0]) is not JSON." }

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
    $live.PostgresSetting = $database.Setting
    $live.ProviderNamed = $database.Named
    $endpoints = @($settings | Where-Object { ($_.name -replace ':', '__') -eq 'Cosmos__Endpoint' -and $_.value })
    if ($endpoints) { $live.CosmosEndpoint = [string]$endpoints[0].value }
    $live.DatabaseKnown = $live.ProviderNamed -or [bool]$live.CosmosEndpoint
    $live.CosmosContainer = Get-LiveCosmosContainer $settings
    $keys = @($settings | Where-Object { ($_.name -replace ':', '__') -eq 'Backup__PublicKey' })
    if ($keys.Count -gt 1) {
        throw 'The API has the Backup__PublicKey setting twice, with its name written in two ways. Remove one in the portal, then re-run.'
    }
    if ($keys) { $live.BackupPublicKey = ([string]$keys[0].value).Trim() }
    $authorities = @($settings | Where-Object { ($_.name -replace ':', '__') -eq 'Entra__Authority' })
    if ($authorities.Count -eq 1) { $live.Authority = [string]$authorities[0].value }
    $clients = @($settings | Where-Object { ($_.name -replace ':', '__') -eq 'Entra__ClientId' })
    if ($clients.Count -eq 1) { $live.ClientId = [string]$clients[0].value }

    $live.Fixed = @{}
    foreach ($setting in $settings | Where-Object { ($_.name -replace ':', '__') -in $FixedSettings -and $_.value }) {
        $live.Fixed[$setting.name -replace ':', '__'] = $setting.value
    }

    # The settings that the template does not know, as they are written there.
    $live.Names = @($settings | ForEach-Object { [string]$_.name })
    $live.Other = [ordered]@{}
    foreach ($setting in $settings | Where-Object { ($_.name -replace ':', '__') -notin $TemplateSettings + $CosmosSettings }) {
        if ($null -eq $setting.value) { throw "Azure returned the setting $($setting.name) without its value, so it could not be kept. Nothing was deployed." }
        $live.Other[[string]$setting.name] = [string]$setting.value
    }
    $live.WebAppName = [string]$names[0]
    $live
}

function Get-OtherSetting {
    <# The settings to hand to the template. It sends the ones for monitoring itself when that is on. #>
    param([Parameter(Mandatory)][hashtable]$Live, [Parameter(Mandatory)][bool]$EnableMonitoring)
    $other = [ordered]@{}
    foreach ($name in $Live.Other.Keys) {
        if (-not ($EnableMonitoring -and ($name -replace ':', '__') -in $MonitoringSettings)) { $other[$name] = $Live.Other[$name] }
    }
    $other
}

function Show-SettingsPlan {
    <#
        What the deployment does to the API's app settings, by name only. Azure's own preview leaves them out.
        $Sent holds the names of the template; $Other what is handed to it besides; $Fixed the values that
        the template gives the $FixedSettings, '' for one that is not known yet.
    #>
    param([Parameter(Mandatory)][hashtable]$Live, [Parameter(Mandatory)][string[]]$Sent, [Parameter(Mandatory)][Collections.IDictionary]$Other,
        [Parameter(Mandatory)][hashtable]$Fixed)
    Write-Info 'app settings of the API, which Azure''s own preview does not show:'
    if ($Other.Count) { Write-Ok "  kept, though the template does not know them: $(@($Other.Keys) -join ', ')" }
    $had = @($Live.Names | ForEach-Object { $_ -replace ':', '__' })
    $new = @($Sent | Where-Object { $_ -notin $had })
    if ($new) { Write-Info "  new: $($new.Count), with what the template gives them" }
    $gone = @($Live.Names | Where-Object { ($_ -replace ':', '__') -notin $Sent -and -not $Other.Contains($_) })
    if ($gone) { Write-Warning "These app settings of the API are removed: $($gone -join ', ')" } else { Write-Ok '  removed: none' }
    $replaced = @($FixedSettings | Where-Object { $Live.Fixed.ContainsKey($_) -and $Live.Fixed[$_] -cne $Fixed[$_] })
    if ($replaced) { Write-Warning "These app settings of the API have another value now, and get the one of the template: $($replaced -join ', ')" }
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
    # Nobody knows what these are, so they count as secret. A short one, such as a number, would hide too much.
    foreach ($value in $Live.Other.Values | Where-Object { $_.Length -ge 8 }) {
        $value
        ConvertTo-JsonText $value
    }
}

function ConvertTo-JsonText {
    <# $Value as JSON writes it, without the quotation marks around it: an error can quote it in that form. #>
    param([Parameter(Mandatory)][string]$Value)
    $json = ConvertTo-Json $Value
    $json.Substring(1, $json.Length - 2)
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
        ConvertTo-JsonText $value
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

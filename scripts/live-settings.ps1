# The app settings that the live API has now, which a deployment has to send again to keep.
# Dot-source it after common.ps1. It defines functions and $NothingLive only and changes nothing when run.

# What Get-LiveSettings returns when there is no API yet.
$NothingLive = @{
    WebAppName = ''; Authority = ''; ReportEmail = ''; Enabled = $true; BlockedLinks = ''
    PublishingOwner = ''; PublishingOwnerSetting = 'Publishing__OwnerUserId'
    DeletedRecipes = $true
}

function Get-LiveSettings {
    <#
        The sharing and publishing settings the API has now: the report address ('' when none), the
        hashes of the blocked links as they are written there ('' when none), whether sharing is
        enabled, which is true only when the setting is missing or says true, as the API reads it, and
        the user ID of the account that may publish recipes ('' when none). Also the web app's name
        ('' when there is none yet), and the sign-in authority it trusts. A failed or empty read
        stops the script: deploying without these values would clear the address, end a pause, open
        the blocked links again or turn public recipes off.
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
}

function Hide-Text {
    <# $Text with every value in $Values replaced, for output that may quote a setting. #>
    param([AllowEmptyString()][string]$Text, [string[]]$Values)
    foreach ($value in $Values | Where-Object { $_ }) {
        $Text = $Text.Replace($value, '<hidden setting>', [StringComparison]::OrdinalIgnoreCase)
    }
    $Text
}

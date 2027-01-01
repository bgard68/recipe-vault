# The one account that may make recipes public: finding it in the site's tenant, and setting it on the
# live API. Dot-source it after common.ps1 and live-settings.ps1. It changes nothing when run.

# Signing in to look can record a consent in the tenant, which stays: too much for a preview.
$LookupSkipped = '-WhatIf: the account is not looked up, so who may make recipes public is shown as it is now'

function Get-SignInTenant {
    <# The External ID tenant in the authority that setup-entra.ps1 writes: its id and initial domain. #>
    param([AllowEmptyString()][string]$Authority)
    # -cnotmatch here and below: ignoring case, .NET also takes the Kelvin sign (U+212A) for a k.
    if ($Authority -cnotmatch '\Ahttps://(?<sub>[A-Za-z0-9-]+)\.ciamlogin\.com/(?<id>[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})/v2\.0/?\z') {
        throw 'The sign-in authority is not https://<sub-domain>.ciamlogin.com/<tenant-id>/v2.0, so the tenant is not known. Nothing was changed.'
    }
    @{ Id = $Matches.id; InitialDomain = "$($Matches.sub).onmicrosoft.com" }
}

function Invoke-OwnerGraph {
    <#
        A read for Find-PublishingOwner. The original error is dropped on purpose, and so are verbose
        and debug output: they quote the request's address, and the owner's email is in it.
    #>
    param([Parameter(Mandatory)][string]$Path)
    $VerbosePreference = $DebugPreference = 'SilentlyContinue'
    $status = 'no answer'
    try {
        return Invoke-Graph GET $Path
    } catch {
        $response = $_.Exception.PSObject.Properties['Response']
        if ($response -and $response.Value) { $status = "HTTP $([int]$response.Value.StatusCode)" }
    }
    throw "Microsoft Graph could not be read ($status). Nothing was changed."
}

function Find-PublishingOwner {
    <#
        The user ID of the one account that may make recipes public: the 'oid' claim the API goes by is
        the Graph user's id. Asks for the email address, and has the operator compare the ID. Returns it
        with the values that no output may show. Everything unclear throws, before any change.

        Only the address an account signs in with counts. mail, otherMails, displayName and the user
        principal name can hold an address that nobody proved to own.
    #>
    param(
        # From Get-SignInTenant.
        [Parameter(Mandatory)][hashtable]$Tenant,
        [AllowEmptyString()][string]$LiveOwner,
        [switch]$UseDeviceCode
    )
    if (-not (Get-Command Connect-MgGraph -ErrorAction Ignore)) {
        throw 'The Microsoft Graph module is missing. Run: Install-Module Microsoft.Graph.Authentication -Scope CurrentUser'
    }
    Write-Info "sign in to the external tenant $($Tenant.Id) as its admin (read only: User.Read, User.Read.All)"
    # Out-Host: setup-all.ps1 pipes this script, and a device code on the output would not be seen.
    Connect-MgGraph -TenantId $Tenant.Id -Scopes 'User.Read', 'User.Read.All' -ContextScope Process -NoWelcome `
        -UseDeviceCode:$UseDeviceCode | Out-Host
    try {
        $context = Get-MgContext
        if (-not $context -or [string]$context.TenantId -ne $Tenant.Id) {
            throw 'Microsoft Graph is signed in to another tenant than the site uses. Nothing was changed.'
        }
        # Not tenantType: User.Read returns only the id, displayName and verifiedDomains of a tenant.
        # That its initial domain is the one of the site's ciamlogin.com address shows the same.
        $domain = $Tenant.InitialDomain
        $organizations = @((Invoke-OwnerGraph 'organization?$select=id,verifiedDomains').value)
        $initial = @($organizations | ForEach-Object { $_.verifiedDomains } | Where-Object { $_.isInitial -eq $true })
        if ($organizations.Count -ne 1 -or [string]$organizations[0].id -ne $Tenant.Id -or $initial.Count -ne 1 -or
            -not [string]::Equals([string]$initial[0].name, $domain, [StringComparison]::OrdinalIgnoreCase)) {
            throw "Microsoft Graph did not confirm that this is the site's External ID tenant. Nothing was changed."
        }

        # Asked for, not a parameter, so that it is not in the shell's history.
        $email = ([string](Read-Host 'Email address the owner signs in to the site with')).Trim()
        if ($email.Length -gt 254 -or $email -cnotmatch "\A[A-Za-z0-9._+'-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+\z") {
            throw 'That is not a plain email address. Nothing was changed.'
        }
        $filter = "identities/any(c:c/issuerAssignedId eq $(ConvertTo-ODataLiteral $email) and c/issuer eq $(ConvertTo-ODataLiteral $domain))"
        $found = Invoke-OwnerGraph "users?`$select=id,accountEnabled,identities,createdDateTime&`$filter=$([uri]::EscapeDataString($filter))"
        $users = @($found.value | Where-Object { $null -ne $_ })
        if ($users.Count -gt 1 -or $found.PSObject.Properties['@odata.nextLink']) {
            throw 'More than one account has that address. Nothing was changed.'
        }
        if ($users.Count -eq 0) {
            throw 'No account signs in with that address. Sign in to the site with it once, then re-run (a new account can take a few minutes to be found). Nothing was changed.'
        }
        $user = $users[0]
        # Graph ignores the issuer in the filter for such an identity, so all of it is checked here.
        $identities = @($user.identities | Where-Object {
                $_.signInType -ceq 'emailAddress' -and
                [string]::Equals([string]$_.issuer, $domain, [StringComparison]::OrdinalIgnoreCase) -and
                [string]::Equals([string]$_.issuerAssignedId, $email, [StringComparison]::OrdinalIgnoreCase)
            })
        if ($identities.Count -eq 0) {
            throw 'The account found does not sign in with that address in this tenant (a guest, for example). Nothing was changed.'
        }
        if ($user.accountEnabled -isnot [bool] -or -not $user.accountEnabled) { throw 'That account is disabled. Nothing was changed.' }
        if ([string]$user.id -cnotmatch '\A[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\z') {
            throw 'Microsoft Graph returned no usable user ID. Nothing was changed.'
        }
        # The API compares it exactly, and the claim is in lower case.
        $userId = ([string]$user.id).ToLowerInvariant()
        $created = if ($user.createdDateTime) { ([datetime]$user.createdDateTime).ToUniversalTime().ToString('yyyy-MM-dd HH:mm') + ' UTC' } else { 'at an unknown time' }

        # In the question, not on an output stream, which may go to a file.
        $answer = Read-Host ("    Found one account, created $created, with User ID $userId`n" +
            "    Sign in to the live site as the owner and open Account. Type yes if its User ID is the same")
        if (([string]$answer).Trim() -ne 'yes') { throw 'Not confirmed. Nothing was changed.' }
        if ($LiveOwner -and $LiveOwner -cne $userId) {
            $answer = Read-Host '    Another account may make recipes public now, and no longer could. Type replace to go on'
            if (([string]$answer).Trim() -ne 'replace') { throw 'Not confirmed. Nothing was changed.' }
        }
        @{ UserId = $userId; Hidden = @($userId, $email, [uri]::EscapeDataString($email)) }
    } finally {
        Disconnect-MgGraph | Out-Null
    }
}

function Set-LivePublishingOwner {
    <# Changes this one setting of the live API ('' removes it), then reads it back. #>
    param(
        [Parameter(Mandatory)][string]$ResourceGroup,
        [Parameter(Mandatory)][hashtable]$Live,
        [AllowEmptyString()][string]$UserId,
        [string[]]$Hidden
    )
    $setting = $Live.PublishingOwnerSetting
    $app = @('--resource-group', $ResourceGroup, '--name', $Live.WebAppName)
    try {
        if ($UserId) {
            # Through standard input (@-), so the ID is not in the process list.
            Invoke-Native -InputText "$setting=$UserId" az webapp config appsettings set @app --settings '@-' --output none | Out-Null
        } else {
            Invoke-Native az webapp config appsettings delete @app --setting-names $setting --output none | Out-Null
        }
    } catch {
        # Azure's message can quote what was sent.
        throw (Hide-Text $_.Exception.Message $Hidden)
    }
    try {
        $now = Get-LiveSettings -ResourceGroup $ResourceGroup
    } catch {
        throw "The setting was sent, but could not be read back. Check $setting on $($Live.WebAppName) in the portal. $(Hide-Text $_.Exception.Message $Hidden)"
    }
    if ($now.WebAppName -cne $Live.WebAppName -or $now.PublishingOwner -cne $UserId) {
        throw "The setting was sent, but reading it back gave something else. Check $setting on $($Live.WebAppName) in the portal."
    }
}

function Invoke-PublishingOwnerOnly {
    <# provision-azure.ps1 -PublishingOwnerOnly: looks the owner up with -SetPublishingOwner, or clears it without. #>
    [CmdletBinding(SupportsShouldProcess)]
    param([Parameter(Mandatory)][string]$ResourceGroup, [switch]$SetPublishingOwner, [switch]$UseDeviceCode)
    Write-Step 'The account that may make recipes public'
    if (-not (Get-Command az -ErrorAction Ignore)) { throw 'az is not installed.' }
    $account = Invoke-Native az account show --output json | ConvertFrom-Json
    Write-Ok "subscription '$($account.name)'"
    $live = Get-LiveSettings -ResourceGroup $ResourceGroup
    if (-not $live.WebAppName) { throw "There is no API in $ResourceGroup yet. Run the script without -PublishingOwnerOnly first." }
    $owner = @{ UserId = ''; Hidden = @() }
    if ($SetPublishingOwner) {
        $tenant = Get-SignInTenant $live.Authority
        if ($WhatIfPreference) {
            Write-Info $LookupSkipped
            return
        }
        $owner = Find-PublishingOwner -Tenant $tenant -LiveOwner $live.PublishingOwner -UseDeviceCode:$UseDeviceCode
        $live = Update-LiveSettings -ResourceGroup $ResourceGroup -Before $live -OwnerConfirmed
    }
    if ($live.PublishingOwner -ceq $owner.UserId) {
        Write-Ok 'already so; nothing to change'
        return
    }
    $action = if ($owner.UserId) { 'set the account that may make recipes public' } else { 'turn public recipes off' }
    if ($PSCmdlet.ShouldProcess($live.WebAppName, "$action, which restarts the API")) {
        $live = Update-LiveSettings -ResourceGroup $ResourceGroup -Before $live -OwnerConfirmed
        Set-LivePublishingOwner -ResourceGroup $ResourceGroup -Live $live -UserId $owner.UserId -Hidden (@($owner.Hidden) + @(Get-HiddenSetting $live))
        Write-Ok 'done, and read back'
    }
}

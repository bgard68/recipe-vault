#Requires -Version 7.2
<#
.SYNOPSIS
    Tests provision-azure.ps1, and setup-all.ps1 with setup-entra.ps1, against stand-ins.

.DESCRIPTION
    Nothing here reaches Azure, Entra or GitHub. az, gh, git, Read-Host and the Microsoft Graph
    commands are stand-ins that record each call, and a call they do not know fails the test. While it
    runs, PATH is empty and only PowerShell's own modules can be found, so the real ones cannot start.
    The scripts run from a copy in a temporary folder, so the .env of this repository is not read or
    written. Every name, ID and address is made up.

    Each case runs in a runspace and host of its own. The host records what -WhatIf prints, which no
    output stream has, and answers what -Confirm asks.

    Not covered: az and gh are functions here, so how the real programs read their arguments is not
    tested (on Windows az is a batch file, and cmd reads them once more), nor what they answer. One case
    starts a real program, PowerShell itself, and checks the arguments and standard input it gets.

.PARAMETER Scripts
    The folder with the scripts to test. Default: this one.

.PARAMETER Filter
    Only the cases whose name is like this.

.EXAMPLE
    pwsh -NoProfile -File scripts/test_provision_azure.ps1
#>
param([string]$Scripts = $PSScriptRoot, [string]$Filter = '*')

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Tenant = '11111111-2222-3333-4444-555555555555'
$UserId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
$OtherId = '99999999-8888-7777-6666-555555555555'
$Authority = "https://rvtest.ciamlogin.com/$Tenant/v2.0"
$Domain = 'rvtest.onmicrosoft.com'
$ProductionQuestion = "create the 'production' environment"
$DeployQuestion = 'deploy infra/main\.bicep'
$Report = 'report@example.com'
$HashA = 'a1' * 32
$HashB = 'b2' * 32
$DatabasePassword = 'made-up;"pass\word'
$Connection = 'Host=db.example;Username=u;Password="made-up;""pass\word";SSL Mode=VerifyFull;Channel Binding=Require'
$NeonHost = 'ep-made-up-123456.us-east-2.aws.neon.tech'
# {Password} keeps the made-up addresses from looking like real ones to the secret scan (.gitleaks.toml).
$MadeUpPassword = 'owner%20word'
$NeonLine = "postgresql://neondb_owner:{Password}@$NeonHost/recipevault?sslmode=require&channel_binding=require".Replace('{Password}', $MadeUpPassword)
$AppConnection = "Host=$NeonHost;Database=recipevault;Username=recipevault_app;Password=made-up;SSL Mode=VerifyFull;Channel Binding=Require"
$NewConnection = $AppConnection.Replace('Password=made-up', 'Password=new-app-word')
$PublicKey = 'MIIB' + 'a+/9' * 60 + '=='
$Kelvin = [string][char]0x212A # .NET takes it for a k when it ignores case

if (-not ('RecipeVaultTest.TestHost' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Globalization;
using System.Management.Automation;
using System.Management.Automation.Host;
using System.Security;
using System.Text;
using System.Text.RegularExpressions;

namespace RecipeVaultTest
{
    public class TestUI : PSHostUserInterface
    {
        public readonly StringBuilder Text = new StringBuilder();
        public readonly List<string> Questions = new List<string>();
        public string YesTo = null; // a question that matches gets Yes, every other one No
        public int NoFirst = 0;     // so many questions get No whatever they are
        // What somebody else changes at Azure while a question that matches waits for its answer.
        public string MeanwhileAt = null;
        public System.Collections.IDictionary Meanwhile = null;
        public System.Collections.IDictionary Settings = null;

        public override int PromptForChoice(string caption, string message, Collection<ChoiceDescription> choices, int defaultChoice)
        {
            Questions.Add(message);
            Text.AppendLine(caption).AppendLine(message);
            if (MeanwhileAt != null && Regex.IsMatch(message, MeanwhileAt))
                foreach (System.Collections.DictionaryEntry change in Meanwhile) Settings[change.Key] = change.Value;
            bool yes = Questions.Count > NoFirst && YesTo != null && Regex.IsMatch(message, YesTo);
            for (int i = 0; i < choices.Count; i++)
                if (choices[i].Label.Replace("&", "") == (yes ? "Yes" : "No")) return i;
            throw new InvalidOperationException("No Yes or No to choose in: " + message);
        }
        public override PSHostRawUserInterface RawUI { get { return null; } }
        public override void Write(string value) { Text.Append(value); }
        public override void Write(ConsoleColor foreground, ConsoleColor background, string value) { Text.Append(value); }
        public override void WriteLine(string value) { Text.AppendLine(value); }
        public override void WriteErrorLine(string value) { Text.AppendLine(value); }
        public override void WriteDebugLine(string value) { Text.AppendLine(value); }
        public override void WriteVerboseLine(string value) { Text.AppendLine(value); }
        public override void WriteWarningLine(string value) { Text.AppendLine(value); }
        public override void WriteProgress(long sourceId, ProgressRecord record) { }
        public override string ReadLine() { throw new InvalidOperationException("nobody to ask"); }
        public override SecureString ReadLineAsSecureString() { throw new InvalidOperationException("nobody to ask"); }
        public override Dictionary<string, PSObject> Prompt(string caption, string message, Collection<FieldDescription> descriptions) { throw new InvalidOperationException("nobody to ask: " + message); }
        public override PSCredential PromptForCredential(string caption, string message, string userName, string targetName) { throw new InvalidOperationException("nobody to ask"); }
        public override PSCredential PromptForCredential(string caption, string message, string userName, string targetName, PSCredentialTypes types, PSCredentialUIOptions options) { throw new InvalidOperationException("nobody to ask"); }
    }

    public class TestHost : PSHost
    {
        private readonly Guid id = Guid.NewGuid();
        public readonly TestUI Screen = new TestUI();
        public override PSHostUserInterface UI { get { return Screen; } }
        public override string Name { get { return "RecipeVaultTest"; } }
        public override Version Version { get { return new Version(1, 0); } }
        public override Guid InstanceId { get { return id; } }
        public override CultureInfo CurrentCulture { get { return CultureInfo.InvariantCulture; } }
        public override CultureInfo CurrentUICulture { get { return CultureInfo.InvariantCulture; } }
        public override void EnterNestedPrompt() { throw new NotSupportedException(); }
        public override void ExitNestedPrompt() { throw new NotSupportedException(); }
        public override void NotifyBeginApplication() { }
        public override void NotifyEndApplication() { }
        public override void SetShouldExit(int exitCode) { }
    }
}
'@
}

# Defined in every case's runspace. $S is the case's state; it is shared with the checks.
$StandIns = {
    function global:Set-ExitCode([int]$Code) { $global:LASTEXITCODE = $Code }
    # Recorded as well as thrown: a script may catch the error and say something else.
    function global:Stop-Unexpected([string]$Call) { $S.Unexpected.Add($Call); throw "unexpected call: $Call" }

    # An error of Azure that quotes every setting, and each blocked link by itself.
    function global:Get-Quote { (@($S.Settings.Values) + @("$($S.Settings['Sharing__BlockedLinks'])" -split ',')) -join "' '" }

    function global:az {
        $stdin = @($input) -join "`n"
        $a = $args -join ' '
        $S.Calls.Add("az $a")
        if ($stdin) { $S.Stdin.Add($stdin) }
        Set-ExitCode 0
        switch -Wildcard ($a) {
            'account show --output json' { return '{"id":"sub","tenantId":"azt","name":"Test sub"}' }
            'provider show --namespace Microsoft.Web *' { return '["Central US"]' }
            'group list *' { if ($S.Group) { return 'centralus' } else { return '' } }
            'group create *' { $S.Group = $true; return }
            'webapp list *' { if ($S.Site) { return '["rv-api-1"]' } else { return '[]' } }
            'webapp config appsettings list *' {
                if ($S.LiveFails) { Set-ExitCode 1; Write-Error "bad settings: '$(Get-Quote)'"; return }
                if ($S.LiveGarbled) { return "[{name: $(Get-Quote)" }
                return (ConvertTo-Json @($S.Settings.GetEnumerator() | ForEach-Object { @{ name = $_.Key; value = $_.Value } }))
            }
            'webapp config appsettings set *' {
                if ($S.SetFails) { Set-ExitCode 1; Write-Error "bad request: $stdin in '$(Get-Quote)'"; return }
                if ($S.SetLies) { return }
                if ($stdin.StartsWith('[')) { foreach ($one in $stdin | ConvertFrom-Json) { $S.Settings[$one.name] = $one.value }; return }
                $name, $value = $stdin -split '=', 2
                $S.Settings[$name] = $value
                return
            }
            'webapp config appsettings delete *' { $S.Settings.Remove(($a -replace '.*--setting-names (\S+).*', '$1')); return }
            'deployment group create *' {
                $S.DeployedOwner = [string]$env:RV_PUBLISHING_OWNER_USER_ID
                $S.Deployed = @{ Email = $env:RV_SHARING_REPORT_EMAIL; Enabled = $env:RV_SHARING_ENABLED; Blocked = $env:RV_SHARING_BLOCKED_LINKS }
                $S.Deployed.DeletedRecipes = $env:RV_DELETED_RECIPES_ENABLED
                $S.Deployed.Provider = $env:RV_DATABASE_PROVIDER
                $S.Deployed.Connection = [string]$env:RV_POSTGRES_CONNECTION_STRING
                $S.Deployed.BackupKey = [string]$env:RV_BACKUP_PUBLIC_KEY
                $S.Deployed.Container = [string]$env:RV_COSMOS_CONTAINER_ID
                $S.Deployed.Cosmos = $env:RV_DEPLOY_COSMOS
                $S.Deployed.WebApp = [string]$env:RV_STATIC_WEB_APP_NAME
                $S.Deployed.Other = [string]$env:RV_OTHER_APP_SETTINGS
                $S.Deployed.Authority = $env:RV_ENTRA_AUTHORITY
                if ($S.DeployFails) { Set-ExitCode 1; Write-Error "InvalidTemplate near '$($S.DeployedOwner)' '$(Get-Quote)'"; return }
                if ($a -like '*--what-if*') { return "what-if: owner -> $($S.DeployedOwner)" }
                $S.Site = $true
                return '{"webAppName":{"value":"rv-api-1"},"apiUrl":{"value":"https://api.test"},"staticWebAppName":{"value":"swa"},"staticWebAppUrl":{"value":"https://web.test"},"deployClientId":{"value":"dep"}}'
            }
            'staticwebapp secrets list *' { return 'made-up-deployment-key' }
            'staticwebapp list --resource-group * --query `[`].name --output json' { if ($S.ListFails) { return '' }; return (ConvertTo-Json @($S.WebApps)) }
            'appservice plan list --resource-group * --query `[`].{name: name, size: sku.name} --output json' { return $S.Plans }
            'staticwebapp show --resource-group * --name recipe-vault-web-abc --query defaultHostname --output tsv' { return 'web.test' }
            'cosmosdb list --resource-group * --query `[`].name --output json' { return (ConvertTo-Json @($S.Accounts)) }
            'webapp show *--query defaultHostName --output tsv' { return 'rv-api-1.azurewebsites.net' }
            default { Stop-Unexpected "az $a" }
        }
    }

    function global:gh {
        $a = $args -join ' '
        $S.Calls.Add("gh $a")
        Set-ExitCode 0
        switch -Wildcard ($a) {
            'auth status' { return 'ok' }
            'repo view --json nameWithOwner *' { return 'o/r' }
            'api repos/o/r --jq *' { return 'o@1/r@2' }
            # As GitHub does it: one page, unless gh is told to ask for all. Each page is its own lines.
            'api --paginate repos/o/r/environments[?]per_page=100 --jq *' { return $S.Environments }
            'api repos/o/r/environments[?]per_page=100 --jq *' { return @($S.Environments)[0] }
            'api repos/o/r/environments/production --jq *' { return $S.Rule }
            'api --paginate repos/o/r/environments/production/deployment-branch-policies[?]per_page=100 --jq *' { return $S.Branches }
            'api --method PUT repos/o/r/environments/production --field *' { return '{}' }
            'api --method POST repos/o/r/environments/production/deployment-branch-policies --raw-field name=main' { return '{}' }
            'variable list --repo o/r --json name,value' { return $S.Variables }
            'variable set * --repo o/r --body *' { return }
            'secret set * --repo o/r --env production --body *' { return }
            'workflow run ci.yml --repo o/r --ref main --raw-field deploy=both' { return }
            default { Stop-Unexpected "gh $a" }
        }
    }

    function global:git {
        $a = $args -join ' '
        $S.Calls.Add("git $a")
        Set-ExitCode 0
        # PowerShell itself takes the -- away when it calls a function.
        if ($a -notlike '-C * check-ignore -q .env') { Stop-Unexpected "git $a" }
    }

    function global:Connect-MgGraph {
        param($TenantId, $Scopes, $ContextScope, [switch]$NoWelcome, [switch]$UseDeviceCode)
        $S.Calls.Add("Connect $TenantId [$($Scopes -join ',')] $ContextScope device=$UseDeviceCode")
        if ($S.ConnectFails) { throw 'sign-in cancelled' }
        $S.Connected = $true
    }
    function global:Get-MgContext { [pscustomobject]@{ TenantId = $S.ContextTenant; Account = 'admin@rvtest' } }
    function global:Disconnect-MgGraph { $S.Calls.Add('Disconnect'); $S.Connected = $false; 'context object' }

    function global:Invoke-MgGraphRequest {
        param($Method, $Uri, $OutputType, $Body, $ContentType)
        $S.Calls.Add("Graph $Method $Uri")
        $path = $Uri -replace '\Ahttps://graph\.microsoft\.com/v1\.0/', ''
        function List([object[]]$Value) { [pscustomobject]@{ value = @($Value) } }
        if ($Method -eq 'GET' -and $path -like 'organization[?]*') {
            # Without the value, as User.Read gets it, unless the kind of tenant is asked for.
            return List ([pscustomobject]@{ id = $S.OrgId; displayName = 'RV'; tenantType = $(if ($path -like '*tenantType*') { 'CIAM' })
                    verifiedDomains = @([pscustomobject]@{ name = $S.Domain; isInitial = $true }) })
        }
        if ($Method -eq 'GET' -and $path -like 'users[?]*') {
            if ($S.GraphFails) { throw "GET $Uri HTTP/2.0 403 Forbidden" }
            $page = [ordered]@{ value = $S.Users }
            if ($S.NextLink) { $page['@odata.nextLink'] = 'https://graph.microsoft.com/next' }
            return [pscustomobject]$page
        }
        # The rest is setup-entra.ps1, which only setup-all.ps1 runs here. Its app exists already.
        if ($S.SetupEntra) {
            if ("$Method $path" -in 'PATCH applications/appobj', 'POST oauth2PermissionGrants') {
                $S.Bodies.Add([string]$Body)
                return [pscustomobject]@{ id = 'x' }
            }
            if ($Method -eq 'GET') {
                switch -Wildcard ($path) {
                    'applications[?]*' {
                        return List ([pscustomobject]@{ id = 'appobj'; appId = 'cid'; spa = [pscustomobject]@{ redirectUris = @() }
                                api = [pscustomobject]@{ oauth2PermissionScopes = @([pscustomobject]@{ id = 's1'; value = 'recipes.access' }) } })
                    }
                    'servicePrincipals(appId=*' {
                        return [pscustomobject]@{ id = 'gsp'; oauth2PermissionScopes = @([pscustomobject]@{ id = 'o1'; value = 'openid' }, [pscustomobject]@{ id = 'o2'; value = 'offline_access' }) }
                    }
                    'servicePrincipals[?]*' { return List ([pscustomobject]@{ id = 'sp' }) }
                    'oauth2PermissionGrants[?]*' { return [pscustomobject]@{ value = @() } }
                    'identity/authenticationEventsFlows' { return List ([pscustomobject]@{ id = 'f'; displayName = 'RecipeVault sign-up and sign-in' }) }
                    'identity/authenticationEventsFlows/f/conditions/applications/includeApplications' { return List ([pscustomobject]@{ appId = 'cid' }) }
                }
            }
        }
        Stop-Unexpected "Graph $Method $Uri"
    }

    # The key tool. Building it is part of the stand-in for postgres-sql.ps1.
    function global:dotnet {
        $S.Sql.Add("dotnet $($args -join ' ')")
        Set-ExitCode ([int]$S.KeyFails)
        if (-not $S.KeyFails) { [IO.File]::WriteAllText($args[-1], 'made-up private key'); $S.NewKey }
    }
    function global:Set-Clipboard { param($Value, [switch]$Confirm) $S.Sql.Add('clipboard emptied') }
    function global:Start-Sleep { param($Seconds) }
    function global:Invoke-WebRequest {
        param($Uri, $TimeoutSec)
        if ($Uri -cne 'https://rv-api-1.azurewebsites.net/api/health') { Stop-Unexpected "GET $Uri" }
        if (-not $S.Health) { throw [Net.Http.HttpRequestException]::new('503') }
        @{ Headers = @{ 'Content-Type' = 'application/json; charset=utf-8'; 'X-Store-Check' = 'ok' }; Content = "{`"storage`":`"$($S.Health)`"}" }
    }
    Set-Variable -Name HOME -Value $S.Home -Scope Global -Force

    function global:Read-Host {
        param($Prompt, [switch]$MaskInput)
        $S.Prompts.Add([string]$Prompt)
        if ($MaskInput) { $S.Masked++ }
        $S.SqlAtPrompt = if ($S.Sql.Count) { $S.Sql[-1] } else { '' }
        if ($S.Prompts.Count -eq $S.MeanwhilePrompt) { foreach ($name in $S.Meanwhile.Keys) { $S.Settings[$name] = $S.Meanwhile[$name] } }
        if ($S.Answers.Count -eq 0) { throw 'Read-Host: no answer' }
        $answer = $S.Answers[0]
        $S.Answers.RemoveAt(0)
        $answer
    }
}

# In place of postgres-sql.ps1, whose own test is test_postgres_sql.ps1: it needs the real driver and a real database.
$SqlStandIn = {
    $AppRole = 'recipevault_app'
    function Import-DatabaseTool { param($RepoRoot, $Folder) $S.Sql.Add('build'); Join-Path $Folder 'tool.dll' }
    function Get-DocumentCount { param($Owner) $S.Sql.Add('count'); $S.Owner = $Owner; $S.Documents }
    function Initialize-Database { param($Owner, $RepoRoot) $S.Sql.Add('initialize'); $S.Owner = $Owner; $S.NewConnection }
    function Set-AppPassword {
        param($Connection)
        if ($S.WrongRights) { throw [InvalidOperationException]::new('The app''s role does not have the rights. Nothing was changed.') }
        $S.Sql.Add('password'); $S.Owner = $Connection
        if ($S.OldPasswordFails -and $Connection -notlike '*neondb_owner*') { throw 'The role that changes the password could not sign in to the database (SQLSTATE 28P01).' }
        $S.NewConnection
    }
}

# Added to neon.ps1: the real one reads the keyboard, which no test has.
$TypedStandIn = {
    function Clear-TypedInput { $S.Sql.Add('typed input thrown away'); $S.ClearedAt = $S.Calls.Count }
}

$RunCase = {
    param($Path, $Arguments)
    $out = [Collections.Generic.List[string]]::new()
    $thrown = ''
    # Kept, not hidden: every case checks what was thrown.
    try { & $Path @Arguments *>&1 | ForEach-Object { $out.Add("$_") } } catch { $thrown = $_.Exception.Message + ' | ' + ($_ | Out-String -Width 9999) }
    @{ Text = ($out -join "`n"); Thrown = $thrown }
}

function New-User {
    param($Id = $UserId.ToUpper(), $Email = 'owner@example.com', $Enabled = $true, $Type = 'emailAddress', $Issuer = $Domain)
    [pscustomobject]@{
        id = $Id; accountEnabled = $Enabled; createdDateTime = '2026-12-01T10:00:00Z'
        identities = @([pscustomobject]@{ signInType = 'userPrincipalName'; issuer = $Domain; issuerAssignedId = "$Id@$Domain" },
            [pscustomobject]@{ signInType = $Type; issuer = $Issuer; issuerAssignedId = $Email })
    }
}
function New-LiveSetting([string]$Owner, [hashtable]$More = @{}) {
    $settings = [ordered]@{ Entra__Authority = $Authority; Publishing__OwnerUserId = $Owner }
    foreach ($name in $More.Keys) { $settings[$name] = $More[$name] }
    $settings
}

$script:Cases = 0; $script:Passed = 0; $script:Failed = 0
function Check([string]$Name, [bool]$Ok, [string]$Detail = '') {
    if ($Ok) { $script:Passed++; return }
    $script:Failed++
    Write-Host "FAIL  $CaseName`: $Name`n      $Detail"
}

# What counts as a change, at Azure, GitHub or Entra.
$Changes = 'az group create*', 'az webapp config appsettings set*', 'az webapp config appsettings delete*', 'az deployment group create*',
    'gh variable set*', 'gh secret set*', 'gh api --method*', 'gh workflow run*', 'Graph P*'

function Test-Case {
    param([string]$CaseName, [hashtable]$State = @{}, [hashtable]$Arguments = @{}, [string[]]$Answers = @(), [string]$Throws, [scriptblock]$Then,
        [string]$Script = 'provision-azure.ps1', [string]$YesTo, [int]$NoFirst = 0)
    if ($CaseName -notlike $Filter) { return }
    $script:Cases++
    $S = @{
        Calls = [Collections.Generic.List[string]]::new(); Stdin = [Collections.Generic.List[string]]::new()
        Prompts = [Collections.Generic.List[string]]::new(); Unexpected = [Collections.Generic.List[string]]::new()
        Bodies = [Collections.Generic.List[string]]::new(); Answers = [Collections.Generic.List[string]]::new([string[]]$Answers)
        Group = $true; Site = $true; Settings = [ordered]@{ Entra__Authority = $Authority }
        Environments = 'production'; Rule = 'custom'; Branches = 'branch main'
        ContextTenant = $Tenant; OrgId = $Tenant; Domain = $Domain; Users = @(New-User); NextLink = $false
        ConnectFails = $false; GraphFails = $false; LiveFails = $false; SetFails = $false; SetLies = $false; DeployFails = $false
        LiveGarbled = $false; Meanwhile = $null; MeanwhilePrompt = 0; MeanwhileAt = ''; Deployed = $null
        Connected = $false; DeployedOwner = $null; SetupEntra = $Script -eq 'setup-all.ps1'
        Plans = '[{"name":"recipe-vault-plan-abc","size":"F1"}]'; ClearedAt = -1; SqlAtPrompt = ''
        WebApps = @(); Accounts = @(); ListFails = $false; Variables = '[]'; NoEnvFile = $false
        Sql = [Collections.Generic.List[string]]::new(); Owner = ''; Documents = 0; NewConnection = $NewConnection; OldPasswordFails = $false; WrongRights = $false
        NewKey = $PublicKey; KeyFails = $false; Health = ''; Masked = 0; Home = (Join-Path $Root "home-$($script:Cases)")
    }
    foreach ($key in $State.Keys) { $S[$key] = $State[$key] }
    # A copy: what one case changes at its Azure must not be there for the next.
    $copy = [ordered]@{}
    foreach ($key in $S.Settings.Keys) { $copy[$key] = $S.Settings[$key] }
    $S.Settings = $copy
    [IO.File]::WriteAllText((Join-Path $Root '.env'), $EnvText)
    # -Force: on Linux a name that begins with a dot is hidden, and a hidden file is not removed without it.
    if ($S.NoEnvFile) { Remove-Item -LiteralPath (Join-Path $Root '.env') -Force }
    foreach ($name in 'RV_DEPLOY_COSMOS', 'RV_STATIC_WEB_APP_NAME', 'RV_OTHER_APP_SETTINGS') { [Environment]::SetEnvironmentVariable($name, 'left-over') }
    $env:RV_PUBLISHING_OWNER_USER_ID = 'left-over'
    $env:RV_POSTGRES_CONNECTION_STRING = 'left-over'
    $env:RV_BACKUP_PUBLIC_KEY = 'left-over'
    $env:RV_COSMOS_CONTAINER_ID = 'left-over'

    $testHost = [RecipeVaultTest.TestHost]::new()
    if ($YesTo) { $testHost.Screen.YesTo = $YesTo }
    $testHost.Screen.NoFirst = $NoFirst
    if ($S.MeanwhileAt) {
        $testHost.Screen.MeanwhileAt = $S.MeanwhileAt
        $testHost.Screen.Meanwhile = $S.Meanwhile
        $testHost.Screen.Settings = $S.Settings
    }
    $runspace = [runspacefactory]::CreateRunspace($testHost)
    $shell = [powershell]::Create()
    try {
        $runspace.Open()
        $runspace.SessionStateProxy.SetVariable('S', $S)
        $shell.Runspace = $runspace
        $null = $shell.AddScript($StandIns.ToString()).Invoke()
        $shell.Commands.Clear()
        $result = $shell.AddScript($RunCase.ToString()).AddArgument((Join-Path $Root 'scripts' $Script)).AddArgument($Arguments).Invoke()[0]
    } finally {
        $shell.Dispose()
        $runspace.Dispose()
    }

    $thrown = $result.Thrown
    $screen = $testHost.Screen.Text.ToString()
    $questions = $testHost.Screen.Questions
    $text = $result.Text + "`n" + $screen + "`n" + $thrown
    $changed = @($S.Calls | Where-Object { $call = $_; $Changes | Where-Object { $call -like $_ } } | Where-Object { $_ -notlike '*--what-if*' })

    Check 'no unexpected call' ($S.Unexpected.Count -eq 0) ($S.Unexpected -join '; ')
    if ($Throws) { Check 'stops with the right message' ($thrown -like "*$Throws*") "got: $thrown" }
    else { Check 'does not stop' (-not $thrown) $thrown }
    if ($Script -eq 'provision-azure.ps1') { Check 'signed out' (-not $S.Connected) }
    else { Check 'owner lookup signed out' (@($S.Calls -like 'Connect*User.Read.All*').Count -eq @($S.Calls -eq 'Disconnect').Count) }
    # The email and the IDs are in no output or error, and in no argument of az or gh.
    $nativeCalls = ($S.Calls | Where-Object { $_ -match '^(az|gh) ' }) -join "`n"
    foreach ($secret in $UserId, $OtherId, $Report, 'new-report@example.com', $HashA, $HashB, 'owner@example.com', 'owner%40example.com', "o'neil+x@example.com", [uri]::EscapeDataString("o'neil+x@example.com"), 'made-up-deployment-key') {
        Check "not shown: $secret" (-not $text.Contains($secret, 'OrdinalIgnoreCase')) $text
        # The deployment key has to be one: gh takes it with --body.
        if ($secret -ne 'made-up-deployment-key') { Check "not an argument: $secret" (-not $nativeCalls.Contains($secret, 'OrdinalIgnoreCase')) $nativeCalls }
    }
    if (-not $Arguments['PublishingOwnerOnly'] -and $null -ne $S.DeployedOwner) { Check 'variable cleared' (-not $env:RV_PUBLISHING_OWNER_USER_ID) }
    if ($null -ne $S.Deployed) { Check 'connection variable cleared' (-not $env:RV_POSTGRES_CONNECTION_STRING) }
    if ($null -ne $S.Deployed) { Check 'variable of the other settings cleared' (-not $env:RV_OTHER_APP_SETTINGS) }
    foreach ($secret in $Connection, $DatabasePassword, 'pass\word', 'pass\\word', 'owner%20word', 'owner word', 'new-app-word', 'unknown-setting-word') {
        Check 'no part of the connection shown' (-not $text.Contains($secret, 'OrdinalIgnoreCase')) $text
        Check 'no part of the connection in an argument' (-not $nativeCalls.Contains($secret, 'OrdinalIgnoreCase')) $nativeCalls
    }
    # On every way out. setup-all.ps1 goes on after the script that asked.
    if ($Script -ne 'setup-all.ps1' -and ($S.Masked -gt 0 -or $S.Sql -like 'dotnet *')) {
        Check 'what was pasted twice is thrown away at the end' ($S.Sql[-1] -ceq 'typed input thrown away' -and $S.ClearedAt -eq @($S.Calls -ne 'Disconnect').Count) ($S.Sql -join '; ')
    }
    # Whatever was blocked or paused a moment before has to be in what is deployed.
    $deployments = @($S.Calls | Where-Object { $_ -like 'az deployment group create*' })
    if ($deployments) {
        $last = $S.Calls[$S.Calls.IndexOf($deployments[0]) - 1]
        if ($State.ContainsKey('Site') -and -not $State['Site'] -and $State['Group'] -ne $false) {
            # The group is there and the site is not: there are no settings to read, and the look for a site is the last.
            Check 'site looked for right before the deployment' ($last -like 'az webapp list *') $last
        } else {
            Check 'settings read right before the deployment' ($last -like 'az webapp config appsettings list *' -or ($last -like 'az group create *' -and -not $State['Site'])) $last
        }
    }
    # A check can stop on a result it did not expect. That fails this case, and the others still run.
    try { if ($Then) { . $Then } } catch { Check 'its checks can run' $false ($_ | Out-String) }
}

# Checks that several cases share.
$NoChange = { Check 'changes nothing' ($changed.Count -eq 0) ($changed -join '; ') }
$NoLookup = { Check 'no sign-in, no prompt' (-not ($S.Calls -match '^(Graph|Connect)') -and $S.Prompts.Count -eq 0) ($S.Calls -join '; ') }
$LookupSkipped = { . $NoLookup; Check 'says so' ($text -like '*not looked up*') $text }
$LeftAlone = { Check 'environment left alone' (-not ($changed -like 'gh api*')) ($changed -join '; ') }
$EnvironmentSeen = {
    . $LeftAlone
    Check 'seen' ($text -like "*'production' environment exists*") $text
    Check 'does not say it would create it' (-not $text.Contains($ProductionQuestion)) $text
}
$NoWarning = { Check 'no warning' ($text -notlike '*may deploy to*') $text }

function Invoke-AllCase {
    $set = @{ SetPublishingOwner = $true }
    $only = @{ SetPublishingOwner = $true; PublishingOwnerOnly = $true }
    $yes = 'owner@example.com', 'yes'

    # ------------------------------------------------ the owner's lookup, with and without a deployment
    foreach ($mode in @{ Name = 'full'; Arguments = $set }, @{ Name = 'only'; Arguments = $only }) {
        $n = $mode.Name; $a = $mode.Arguments
        Test-Case "$n none" @{ Users = @() } $a $yes 'No account signs in' $NoChange
        Test-Case "$n two" @{ Users = @((New-User), (New-User $OtherId)) } $a $yes 'More than one account' $NoChange
        Test-Case "$n next page" @{ NextLink = $true } $a $yes 'More than one account' $NoChange
        Test-Case "$n empty page with a next one" @{ Users = @(); NextLink = $true } $a $yes 'More than one account' $NoChange
        Test-Case "$n disabled" @{ Users = @(New-User -Enabled $false) } $a $yes 'disabled' $NoChange
        Test-Case "$n enabled unknown" @{ Users = @(New-User -Enabled $null) } $a $yes 'disabled' $NoChange
        Test-Case "$n guest" @{ Users = @(New-User -Type 'federated' -Issuer 'ExternalAzureAD') } $a $yes 'guest, for example' $NoChange
        Test-Case "$n pending guest, own domain" @{ Users = @(New-User -Type 'userPrincipalName') } $a $yes 'guest, for example' $NoChange
        Test-Case "$n wrong issuer" @{ Users = @(New-User -Issuer 'evil.onmicrosoft.com') } $a $yes 'guest, for example' $NoChange
        Test-Case "$n other email in the answer" @{ Users = @(New-User -Email 'someone@example.com') } $a $yes 'guest, for example' $NoChange
        Test-Case "$n id not a GUID" @{ Users = @(New-User -Id 'abc') } $a $yes 'no usable user ID' $NoChange
        Test-Case "$n context of another tenant" @{ ContextTenant = $OtherId } $a $yes 'another tenant' $NoChange
        Test-Case "$n organization of another tenant" @{ OrgId = $OtherId } $a $yes 'did not confirm' $NoChange
        Test-Case "$n other initial domain" @{ Domain = 'contoso.onmicrosoft.com' } $a $yes 'did not confirm' $NoChange
        Test-Case "$n initial domain that only starts alike" @{ Domain = 'rvtest.onmicrosoft.com.evil.example' } $a $yes 'did not confirm' $NoChange
        Test-Case "$n sign-in fails" @{ ConnectFails = $true } $a $yes 'sign-in cancelled' $NoChange
        Test-Case "$n Graph fails" @{ GraphFails = $true } $a $yes 'could not be read' $NoChange
        Test-Case "$n confirmation refused" @{} $a ('owner@example.com', 'n') 'Not confirmed' $NoChange
        Test-Case "$n confirmation empty" @{} $a ('owner@example.com', '') 'Not confirmed' $NoChange
        Test-Case "$n no one to ask" @{} $a @('owner@example.com') 'no answer' $NoChange
        Test-Case "$n replace refused" @{ Settings = (New-LiveSetting $OtherId) } $a ($yes + 'yes') 'Not confirmed' $NoChange
        Test-Case "$n live settings unreadable" @{ LiveFails = $true } $a $yes 'failed (exit 1)' $NoChange
        foreach ($hostile in "x' or 1 eq 1 or 'a@b.co", "a@b.co&`$top=999", 'a@b.co" & calc', "a@b.co`nx", '$(calc)@b.co', ('a' * 65 + '@b.co'), 'a#@b.co', '', 'a%27@b.co', "${Kelvin}im@b.co", "a@b$Kelvin.co") {
            Test-Case "$n hostile [$hostile]" @{} $a @($hostile, 'yes') 'not a plain email' {
                Check 'nothing looked up' (-not ($S.Calls -like '*users*'))
                . $NoChange
                Check 'not quoted' (-not $hostile -or -not $text.Contains($hostile)) $text
            }
        }
    }

    # ------------------------------------------------------------ the owner, with a deployment
    Test-Case 'full sets a first owner' @{} $set $yes '' {
        Check 'lower-case ID deployed' ($S.DeployedOwner -ceq $UserId) $S.DeployedOwner
        Check 'two scopes, process' ($S.Calls -contains "Connect $Tenant [User.Read,User.Read.All] Process device=False") ($S.Calls -join '; ')
        $out = $S.Calls.IndexOf('Disconnect')
        $deploy = $S.Calls.IndexOf(@($S.Calls -like 'az deployment*')[0])
        Check 'signed out before the deployment' ($out -ge 0 -and $out -lt $deploy)
        Check 'ID in exactly one prompt, with the date' (@($S.Prompts | Where-Object { $_.Contains($UserId) }).Count -eq 1 -and $S.Prompts[1] -like '*2026-12-01 10:00 UTC*') ($S.Prompts -join '|')
    }
    Test-Case 'full replaces' @{ Settings = (New-LiveSetting $OtherId) } $set ($yes + 'replace') '' { Check 'new ID deployed' ($S.DeployedOwner -ceq $UserId) $S.DeployedOwner }
    Test-Case 'full same owner asks no replace' @{ Settings = (New-LiveSetting $UserId) } $set $yes '' { Check 'kept' ($S.DeployedOwner -ceq $UserId) $S.DeployedOwner; Check '2 prompts' ($S.Prompts.Count -eq 2) }
    Test-Case 'full left out keeps the live value' @{ Settings = (New-LiveSetting $OtherId) } @{} @() '' { Check 'kept' ($S.DeployedOwner -ceq $OtherId) $S.DeployedOwner; . $NoLookup }
    Test-Case 'full clears' @{ Settings = (New-LiveSetting $OtherId) } @{ ClearPublishingOwner = $true } @() '' { Check 'empty' ($S.DeployedOwner -ceq '') $S.DeployedOwner; . $NoLookup }
    Test-Case 'full deployment fails and quotes the ID' @{ DeployFails = $true } $set $yes '<hidden setting>'
    Test-Case 'full -WhatIf' @{ Settings = (New-LiveSetting $OtherId) } ($set + @{ WhatIf = $true }) ($yes + 'replace') '' {
        . $NoChange; . $LookupSkipped; . $EnvironmentSeen; . $NoWarning
        Check 'preview keeps the live ID' ($S.DeployedOwner -ceq $OtherId) $S.DeployedOwner
        Check 'what-if output hides the ID' ($text -like '*owner -> <hidden setting>*') $text
    }
    Test-Case 'full other authority live' @{ Settings = [ordered]@{ Entra__Authority = "https://other.ciamlogin.com/$OtherId/v2.0" } } $set $yes 'trusts another sign-in tenant' $NoChange
    Test-Case 'full address with + and quote' @{ Users = @(New-User -Email "O'Neil+x@Example.com") } $set @("o'neil+x@example.com", 'yes') '' {
        Check 'set' ($S.DeployedOwner -ceq $UserId) $S.DeployedOwner
        $uri = @($S.Calls -like '*users?*')[0]
        $query = [uri]::UnescapeDataString(($uri -split 'filter=')[1])
        Check 'filter encoded' ($uri -notmatch 'filter=.*[ +'']' -and $uri -like '*%2Bx%40example.com%27*') $uri
        Check 'filter right' ($query -ceq "identities/any(c:c/issuerAssignedId eq 'o''neil+x@example.com' and c/issuer eq '$Domain')") $query
    }
    Test-Case 'bad authority stops before any change' @{} @{ EnvFile = (Join-Path $Root 'bad.env') } @() 'tenant is not known' $NoChange

    # ---------------------------------------------------------------------------- a new site
    Test-Case 'new site, no group' @{ Group = $false; Site = $false } $set @() '' {
        . $NoLookup
        Check 'deployed without an owner' ($S.DeployedOwner -ceq '') $S.DeployedOwner
        Check 'one line names the command' (@($text -split "`n" | Where-Object { $_ -like "*first sign-in*-ResourceGroup 'rg-recipevaultapp' -SetPublishingOwner -PublishingOwnerOnly*" }).Count -eq 1) $text
    }
    Test-Case 'new site -WhatIf' @{ Group = $false; Site = $false; Environments = '' } ($set + @{ WhatIf = $true }) @() '' $NoChange

    # ---------------------------------------------------------------- the production environment
    Test-Case 'environment missing' @{ Environments = '' } @{} @() '' {
        Check 'created, then main' (($changed -join '|') -like '*PUT repos/o/r/environments/production --field deployment_branch_policy*protected_branches*=false*custom_branch_policies*=true|*POST repos/o/r/environments/production/deployment-branch-policies --raw-field name=main|*') ($changed -join '|')
    }
    Test-Case 'environment missing -WhatIf' @{ Environments = '' } @{ WhatIf = $true } @() '' {
        . $NoChange
        Check 'says it would create it' ($screen.Contains($ProductionQuestion)) $screen
    }
    Test-Case 'environment open to all' @{ Rule = 'any' } @{} @() '' { Check 'warned' ($text -like '*Every branch may deploy*') $text; . $LeftAlone }
    Test-Case 'environment for protected branches' @{ Rule = 'protected' } @{} @() '' { Check 'said' ($text -like '*every protected branch may deploy*') $text; . $LeftAlone }
    Test-Case 'environment without a branch' @{ Branches = '' } @{} @() '' { Check 'warned' ($text -like '*No branch may deploy*') $text; . $LeftAlone }
    Test-Case 'environment exactly main' @{} @{} @() '' $NoWarning
    Test-Case 'environment with a similar name only' @{ Environments = @('production-old', 'preproduction') } @{} @() '' { Check 'created' ([bool]($changed -like 'gh api --method PUT*')) }
    $listed = [ordered]@{
        'alone'           = @('production')
        'on page 2'       = @("staging`ndev", "test`nproduction")
        'on page 2, CR LF' = @("a`r`nb`r", "production`r")
    }
    foreach ($where in $listed.Keys) {
        $state = @{ Environments = $listed[$where] }
        Test-Case "environment $where" $state @{} @() '' $EnvironmentSeen
        # ForEach-Object <member> obeys -WhatIf and -Confirm, and would lose the names here.
        Test-Case "environment $where -WhatIf" $state @{ WhatIf = $true } @() '' { . $NoChange; . $EnvironmentSeen; . $NoWarning }
        Test-Case "environment $where -Confirm, Yes only to its creation" $state @{ Confirm = $true } @() '' { . $NoChange; . $EnvironmentSeen; . $NoWarning } -YesTo ([regex]::Escape($ProductionQuestion))
        Test-Case "environment $where -Confirm, No once, then Yes" $state @{ Confirm = $true } @() '' { . $NoChange; . $EnvironmentSeen; . $NoWarning } -YesTo '.' -NoFirst 1
    }
    foreach ($rules in '*', 'main*', 'release/*') {
        Test-Case "environment rule [$rules]" @{ Branches = "branch $rules" } @{} @() '' { Check 'warned' ($text -like '*More or other than the main branch*') $text; . $LeftAlone }
    }
    Test-Case 'environment rule [*] -WhatIf' @{ Branches = 'branch *' } @{ WhatIf = $true } @() '' { Check 'warned' ($text -like '*More or other than the main branch*') $text; . $NoChange }
    Test-Case 'environment rules main and another, two pages' @{ Branches = @('branch main', 'branch dev') } @{} @() '' { Check 'warned' ($text -like '*More or other than the main branch*') $text }
    Test-Case 'environment rule for a tag named main' @{ Branches = 'tag main' } @{} @() '' { Check 'warned' ($text -like '*More or other than the main branch*') $text }

    # ------------------------------------------------------------------------------- -Confirm
    Test-Case '-Confirm, No to all' @{} @{ Confirm = $true } @() '' { . $NoChange; Check 'asked about the deployment' ($questions.Count -eq 1) ($questions -join '; ') }
    Test-Case '-Confirm, environment refused, then Yes' @{ Environments = '' } @{ Confirm = $true } @() 'its creation was refused' {
        . $NoChange
        Check 'asked nothing more' ($questions.Count -eq 1) ($questions -join '; ')
    } -YesTo '.' -NoFirst 1
    Test-Case '-Confirm, environment refused, new site' @{ Environments = ''; Group = $false; Site = $false } @{ Confirm = $true } @() 'its creation was refused' $NoChange -YesTo '.' -NoFirst 1
    Test-Case '-Confirm, Yes only to the environment' @{ Environments = '' } @{ Confirm = $true } @() '' {
        Check 'only the environment' ($changed.Count -eq 2 -and @($changed -like 'gh api --method *').Count -eq 2) ($changed -join '; ')
    } -YesTo ([regex]::Escape($ProductionQuestion))
    Test-Case '-Confirm, Yes to all' @{} @{ Confirm = $true } @() '' { . $EnvironmentSeen; Check 'deployed' ([bool]($changed -like 'az deployment group create*')) ($changed -join '; ') } -YesTo '.'
    Test-Case '-Confirm, new group refused' @{ Group = $false; Site = $false } @{ Confirm = $true } @() '' $NoChange
    Test-Case 'only -Confirm, No' @{} ($only + @{ Confirm = $true }) $yes '' $NoChange
    Test-Case 'only -Confirm, Yes' @{} ($only + @{ Confirm = $true }) $yes '' { Check 'stored' ($S.Settings['Publishing__OwnerUserId'] -ceq $UserId) } -YesTo '.'

    # ------------------------------------------- the settings that a deployment has to pass on
    $sharing = @{ Sharing__ReportEmail = $Report; Sharing__Enabled = 'false'; Sharing__BlockedLinks = "$HashA,$HashB" }
    $blockedToo = [ordered]@{ Sharing__ReportEmail = 'new-report@example.com'; Sharing__Enabled = 'false'; Sharing__BlockedLinks = "$HashA,$HashB" }
    $before = @{ Sharing__ReportEmail = $Report; Sharing__Enabled = 'true'; Sharing__BlockedLinks = $HashA }
    function Get-Deployed { "$($S.Deployed.Email) $($S.Deployed.Enabled) $($S.Deployed.Blocked)" }
    $PassedOn = { Check 'address, pause and blocked links passed on' ((Get-Deployed) -ceq "$Report false $HashA,$HashB") (Get-Deployed) }
    $NewPassedOn = { Check 'what was changed meanwhile is passed on' ((Get-Deployed) -ceq "new-report@example.com false $HashA,$HashB") (Get-Deployed) }
    Test-Case 'sharing kept' @{ Settings = (New-LiveSetting $OtherId $sharing) } @{} @() '' $PassedOn
    Test-Case 'sharing kept -WhatIf' @{ Settings = (New-LiveSetting $OtherId $sharing) } @{ WhatIf = $true } @() '' { . $NoChange; . $PassedOn }
    Test-Case 'sharing kept, names with a colon' @{ Settings = (New-LiveSetting $OtherId @{ 'Sharing:ReportEmail' = $Report; 'Sharing:Enabled' = 'false'; 'sharing:blockedlinks' = "$HashA,$HashB" }) } @{} @() '' $PassedOn
    Test-Case 'sharing on and never paused' @{ Settings = (New-LiveSetting '' @{ Sharing__ReportEmail = $Report }) } @{} @() '' { Check 'as it was' ((Get-Deployed) -ceq "$Report true ") (Get-Deployed) }
    Test-Case 'sharing, unclear pause' @{ Settings = (New-LiveSetting '' @{ Sharing__Enabled = 'maybe' }) } @{} @() '' { Check 'paused' ($S.Deployed.Enabled -ceq 'false') (Get-Deployed) }
    Test-Case 'sharing, new address' @{ Settings = (New-LiveSetting '' $sharing) } @{ SharingReportEmail = 'new-report@example.com' } @() '' $NewPassedOn
    Test-Case 'sharing, address removed' @{ Settings = (New-LiveSetting '' $sharing) } @{ SharingReportEmail = '' } @() '' { Check 'only the address' ((Get-Deployed) -ceq " false $HashA,$HashB") (Get-Deployed) }
    foreach ($twice in 'Publishing:OwnerUserId', 'Sharing:ReportEmail', 'Sharing:Enabled', 'Sharing:BlockedLinks') {
        Test-Case "setting twice [$twice]" @{ Settings = (New-LiveSetting $OtherId ($sharing + @{ $twice = 'x' })) } @{} @() 'twice, with its name written in two ways' $NoChange
    }
    Test-Case 'owner twice, only' @{ Settings = (New-LiveSetting $OtherId @{ 'Publishing:OwnerUserId' = $UserId }) } $only $yes 'twice, with its name written in two ways' $NoChange
    Test-Case 'blocked links in parts' @{ Settings = (New-LiveSetting '' @{ Sharing__BlockedLinks__0 = $HashA }) } @{} @() 'in numbered parts' $NoChange
    Test-Case 'settings without values' @{ Settings = [ordered]@{ Entra__Authority = $null; Sharing__BlockedLinks = $null } } @{} @() 'without their values' $NoChange
    Test-Case 'settings without values, only' @{ Settings = [ordered]@{ Entra__Authority = $null; Publishing__OwnerUserId = $null } } @{ ClearPublishingOwner = $true; PublishingOwnerOnly = $true } @() 'without their values' $NoChange

    # ------------------------------------ changed by somebody else while a question waits
    foreach ($prompt in 1, 2, 3) {
        $state = @{ Settings = (New-LiveSetting $OtherId $before); Meanwhile = $blockedToo; MeanwhilePrompt = $prompt }
        Test-Case "link blocked during prompt $prompt" $state $set ($yes + 'replace') '' { . $NewPassedOn; Check 'owner set' ($S.DeployedOwner -ceq $UserId) $S.DeployedOwner }
    }
    foreach ($question in $DeployQuestion, [regex]::Escape($ProductionQuestion)) {
        $state = @{ Settings = (New-LiveSetting $OtherId $before); Environments = ''; Meanwhile = $blockedToo; MeanwhileAt = $question }
        Test-Case "link blocked during -Confirm [$question]" $state @{ Confirm = $true } @() '' { . $NewPassedOn; Check 'deployed' ([bool]($changed -like 'az deployment*')) } -YesTo '.'
    }
    Test-Case 'owner changed during -Confirm, not asked about' @{ Settings = (New-LiveSetting $OtherId); Meanwhile = @{ Publishing__OwnerUserId = $UserId }; MeanwhileAt = $DeployQuestion } @{ Confirm = $true } @() '' {
        Check 'the new one is kept' ($S.DeployedOwner -ceq $UserId) $S.DeployedOwner
    } -YesTo '.'
    $ownerChanged = @{ Publishing__OwnerUserId = 'cccccccc-0000-0000-0000-000000000000' }
    $NotWritten = { Check 'owner not written' (-not ($changed -match '^az (deployment|webapp)')) ($changed -join '; ') }
    Test-Case 'owner changed during the lookup' @{ Meanwhile = $ownerChanged; MeanwhilePrompt = 2; Environments = '' } $set $yes 'was changed while this script waited' $NoChange
    Test-Case 'owner changed during the lookup, only' @{ Meanwhile = $ownerChanged; MeanwhilePrompt = 2 } $only $yes 'was changed while this script waited' $NoChange
    Test-Case 'owner was right, changed during the lookup, only' @{ Settings = (New-LiveSetting $UserId); Meanwhile = $ownerChanged; MeanwhilePrompt = 2 } $only $yes 'was changed while this script waited' $NoChange
    Test-Case 'owner changed during -Confirm' @{ Meanwhile = $ownerChanged; MeanwhileAt = $DeployQuestion } ($set + @{ Confirm = $true }) $yes 'was changed while this script waited' $NotWritten -YesTo '.'
    Test-Case 'owner changed during -Confirm, clear' @{ Settings = (New-LiveSetting $OtherId); Meanwhile = $ownerChanged; MeanwhileAt = $DeployQuestion } @{ ClearPublishingOwner = $true; Confirm = $true } @() 'was changed while this script waited' $NotWritten -YesTo '.'
    Test-Case 'owner changed during -Confirm, only' @{ Meanwhile = $ownerChanged; MeanwhileAt = 'restarts the API' } ($only + @{ Confirm = $true }) $yes 'was changed while this script waited' $NoChange -YesTo '.'
    Test-Case 'sign-in tenant changed during the lookup, only' @{ Meanwhile = @{ Entra__Authority = "https://other.ciamlogin.com/$OtherId/v2.0" }; MeanwhilePrompt = 2 } $only $yes 'was changed while this script waited' $NoChange

    # -------------------------------------------------- Recently deleted, switched off or on
    $DeletedOff = { Check 'stays off' ($S.Deployed.DeletedRecipes -ceq 'false') $S.Deployed.DeletedRecipes; Check 'says so' ($text -like '*Recently deleted is switched off and stays off*') $text }
    $DeletedOn = { Check 'on' ($S.Deployed.DeletedRecipes -ceq 'true') $S.Deployed.DeletedRecipes; Check 'does not say it is off' ($text -notlike '*Recently deleted*') $text }
    foreach ($value in 'false', 'False', 'off', '', ' ', '1') {
        Test-Case "recently deleted [$value] is off" @{ Settings = (New-LiveSetting '' @{ DeletedRecipes__Enabled = $value }) } @{} @() '' $DeletedOff
    }
    foreach ($value in 'true', 'True', ' true ') {
        Test-Case "recently deleted [$value] is on" @{ Settings = (New-LiveSetting '' @{ DeletedRecipes__Enabled = $value }) } @{} @() '' $DeletedOn
    }
    Test-Case 'recently deleted absent is on' @{ Settings = (New-LiveSetting '') } @{} @() '' $DeletedOn
    Test-Case 'recently deleted, new site' @{ Group = $false; Site = $false } @{} @() '' $DeletedOn
    Test-Case 'recently deleted off, name with a colon' @{ Settings = (New-LiveSetting '' @{ 'deletedrecipes:enabled' = 'false' }) } @{} @() '' $DeletedOff
    Test-Case 'recently deleted off -WhatIf' @{ Settings = (New-LiveSetting '' @{ DeletedRecipes__Enabled = 'false' }) } @{ WhatIf = $true } @() '' { . $NoChange; . $DeletedOff }
    Test-Case 'recently deleted twice' @{ Settings = (New-LiveSetting '' @{ DeletedRecipes__Enabled = 'true'; 'DeletedRecipes:Enabled' = 'false' }) } @{} @() 'twice, with its name written in two ways' $NoChange
    Test-Case 'recently deleted does not follow sharing' @{ Settings = (New-LiveSetting '' @{ Sharing__Enabled = 'false' }) } @{} @() '' $DeletedOn
    foreach ($was in @{}, @{ DeletedRecipes__Enabled = 'true' }) {
        $state = @{ Settings = (New-LiveSetting '' $was); Meanwhile = @{ DeletedRecipes__Enabled = 'false' } }
        Test-Case "recently deleted switched off during the lookup, was [$($was.Values)]" ($state + @{ MeanwhilePrompt = 2 }) $set $yes '' $DeletedOff
        $state.Settings = New-LiveSetting '' $was
        Test-Case "recently deleted switched off during -Confirm, was [$($was.Values)]" ($state + @{ MeanwhileAt = $DeployQuestion }) @{ Confirm = $true } @() '' $DeletedOff -YesTo '.'
    }

    # ------------------------------------------------------- the database that the API uses
    $postgres = @{ Database__Provider = 'Postgres'; Postgres__ConnectionString = $Connection }
    $OnCosmos = { Check 'stays on Cosmos, no connection' ($S.Deployed.Provider -ceq 'Cosmos' -and $S.Deployed.Connection -ceq '') "$($S.Deployed.Provider)" }
    $OnPostgres = {
        Check 'stays on Postgres' ($S.Deployed.Provider -ceq 'Postgres') "$($S.Deployed.Provider)"
        Check 'connection passed on unchanged' ($S.Deployed.Connection -ceq $Connection)
    }
    Test-Case 'database, new site' @{ Group = $false; Site = $false } @{} @() '' $OnCosmos
    Test-Case 'database, live site from before the setting' @{ Settings = (New-LiveSetting '') } @{} @() '' $OnCosmos
    Test-Case 'database Cosmos, empty connection' @{ Settings = (New-LiveSetting '' @{ Database__Provider = 'Cosmos'; Postgres__ConnectionString = '' }) } @{} @() '' $OnCosmos
    Test-Case 'database Cosmos again, connection kept' @{ Settings = (New-LiveSetting '' @{ Database__Provider = 'Cosmos'; Postgres__ConnectionString = $Connection }) } @{} @() '' {
        Check 'Cosmos, with the connection' ($S.Deployed.Provider -ceq 'Cosmos' -and $S.Deployed.Connection -ceq $Connection) "$($S.Deployed.Provider)"
    }
    Test-Case 'database Postgres' @{ Settings = (New-LiveSetting '' $postgres) } @{} @() '' $OnPostgres
    Test-Case 'database Postgres, names with a colon, other case' @{ Settings = (New-LiveSetting '' @{ 'database:provider' = ' postgres '; 'Postgres:connectionString' = $Connection }) } @{} @() '' $OnPostgres
    Test-Case 'database Postgres -WhatIf' @{ Settings = (New-LiveSetting '' $postgres) } @{ WhatIf = $true } @() '' { . $NoChange; . $OnPostgres }
    Test-Case 'all: database Postgres' @{ Settings = (New-LiveSetting '' $postgres) } @{ TenantId = $Tenant } @() '' $OnPostgres 'setup-all.ps1'
    foreach ($nothing in $null, '', '  ') {
        Test-Case "database Postgres, connection [$nothing]" @{ Settings = (New-LiveSetting '' @{ Database__Provider = 'Postgres'; Postgres__ConnectionString = $nothing }) } @{} @() 'gave no Postgres__ConnectionString' $NoChange
    }
    Test-Case 'database Postgres, connection not there' @{ Settings = (New-LiveSetting '' @{ Database__Provider = 'Postgres' }) } @{} @() 'gave no Postgres__ConnectionString' $NoChange
    Test-Case 'database connection without a provider' @{ Settings = (New-LiveSetting '' @{ Postgres__ConnectionString = $Connection }) } @{} @() 'the database it uses is not known' $NoChange
    foreach ($other in 'LocalFile', 'PostgreSQL', '1', $Connection) {
        Test-Case "database unknown [$($other.Length)]" @{ Settings = (New-LiveSetting '' @{ Database__Provider = $other; Postgres__ConnectionString = $Connection }) } @{} @() 'neither Cosmos nor Postgres' $NoChange
    }
    foreach ($twice in @{ 'Database:Provider' = 'Cosmos' }, @{ 'Postgres:ConnectionString' = 'x' }) {
        Test-Case "database setting twice [$($twice.Keys)]" @{ Settings = (New-LiveSetting '' ($postgres + $twice)) } @{} @() 'twice, with its name written in two ways' $NoChange
    }
    Test-Case 'database switched during -Confirm' @{ Settings = (New-LiveSetting ''); Meanwhile = $postgres; MeanwhileAt = $DeployQuestion } @{ Confirm = $true } @() '' $OnPostgres -YesTo '.'
    Test-Case 'database connection lost during -Confirm' @{ Settings = (New-LiveSetting '' $postgres); Meanwhile = @{ Postgres__ConnectionString = '' }; MeanwhileAt = $DeployQuestion } @{ Confirm = $true } @() 'gave no Postgres__ConnectionString' $NoChange -YesTo '.'
    Test-Case 'database, deployment fails and quotes the connection' @{ Settings = (New-LiveSetting '' $postgres); DeployFails = $true } @{} @() '<hidden setting>'
    Test-Case 'database, failed read quotes the connection' @{ Settings = (New-LiveSetting '' $postgres); LiveFails = $true } @{} @() 'message is left out' $NoChange
    Test-Case 'database, only set fails and quotes the connection' @{ Settings = (New-LiveSetting '' $postgres); SetFails = $true } $only $yes '<hidden setting>'

    # ------------------------------------------------- the public key for the API's own backups
    $backupKey = 'MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA+made/up=='
    $KeyKept = {
        Check 'key passed on unchanged' ($S.Deployed.BackupKey -ceq $backupKey) "$($S.Deployed.BackupKey)"
        Check 'does not say that there are none' ($text -notlike '*NO backups*') $text
    }
    $NoKey = { Check 'no key' ($S.Deployed.BackupKey -ceq '') "$($S.Deployed.BackupKey)" }
    $NoBackups = { . $NoKey; Check 'says so' ($text -like '*NO backups*Backup__PublicKey is not set*') $text }
    Test-Case 'backup key' @{ Settings = (New-LiveSetting '' ($postgres + @{ Backup__PublicKey = $backupKey })) } @{} @() '' { . $KeyKept; . $OnPostgres }
    Test-Case 'backup key, name with a colon, other case' @{ Settings = (New-LiveSetting '' ($postgres + @{ 'backup:publickey' = " $backupKey " })) } @{} @() '' $KeyKept
    Test-Case 'backup key kept with Cosmos' @{ Settings = (New-LiveSetting '' @{ Backup__PublicKey = $backupKey }) } @{} @() '' { . $KeyKept; . $OnCosmos }
    Test-Case 'backup key -WhatIf' @{ Settings = (New-LiveSetting '' ($postgres + @{ Backup__PublicKey = $backupKey })) } @{ WhatIf = $true } @() '' { . $NoChange; . $KeyKept }
    Test-Case 'all: backup key' @{ Settings = (New-LiveSetting '' ($postgres + @{ Backup__PublicKey = $backupKey })) } @{ TenantId = $Tenant } @() '' $KeyKept 'setup-all.ps1'
    Test-Case 'backup key absent' @{ Settings = (New-LiveSetting '' $postgres) } @{} @() '' $NoBackups
    foreach ($nothing in $null, '', '  ') {
        Test-Case "backup key [$nothing]" @{ Settings = (New-LiveSetting '' ($postgres + @{ Backup__PublicKey = $nothing })) } @{} @() '' $NoBackups
    }
    Test-Case 'backup key absent with Cosmos' @{ Settings = (New-LiveSetting '') } @{} @() '' { . $NoKey; Check 'says nothing of it' ($text -notlike '*backup*') $text }
    Test-Case 'backup key, new site' @{ Group = $false; Site = $false } @{} @() '' $NoKey
    Test-Case 'backup key twice' @{ Settings = (New-LiveSetting '' ($postgres + @{ Backup__PublicKey = $backupKey; 'Backup:PublicKey' = 'x' })) } @{} @() 'twice, with its name written in two ways' $NoChange
    Test-Case 'backup key set during -Confirm' @{ Settings = (New-LiveSetting '' $postgres); Meanwhile = @{ Backup__PublicKey = $backupKey }; MeanwhileAt = $DeployQuestion } @{ Confirm = $true } @() '' $KeyKept -YesTo '.'

    # ------------------------------------------------- the Cosmos DB container that the API uses
    $container = 'Recipes-back_2'
    $ContainerKept = {
        Check 'container passed on unchanged' ($S.Deployed.Container -ceq $container) "$($S.Deployed.Container)"
        Check 'says so' ($text -clike "*container stays $container (Cosmos__ContainerId)*") $text
    }
    $DefaultContainer = {
        Check 'Recipes' ($S.Deployed.Container -ceq 'Recipes') "$($S.Deployed.Container)"
        Check 'says nothing of it' ($text -notlike '*Cosmos__ContainerId*') $text
    }
    Test-Case 'container, new site' @{ Group = $false; Site = $false } @{} @() '' $DefaultContainer
    Test-Case 'container absent' @{ Settings = (New-LiveSetting '') } @{} @() '' $DefaultContainer
    foreach ($usual in $null, '', '  ', 'Recipes', ' Recipes ') {
        Test-Case "container [$usual]" @{ Settings = (New-LiveSetting '' @{ Cosmos__ContainerId = $usual }) } @{} @() '' $DefaultContainer
    }
    Test-Case 'container kept' @{ Settings = (New-LiveSetting '' @{ Cosmos__ContainerId = $container }) } @{} @() '' { . $ContainerKept; . $OnCosmos }
    Test-Case 'container kept with Postgres' @{ Settings = (New-LiveSetting '' ($postgres + @{ Cosmos__ContainerId = $container })) } @{} @() '' { . $ContainerKept; . $OnPostgres }
    Test-Case 'container kept, name with a colon, other case' @{ Settings = (New-LiveSetting '' @{ 'cosmos:containerid' = " $container " }) } @{} @() '' $ContainerKept
    # Cosmos DB takes these for two containers.
    Test-Case 'container that differs from Recipes in case only' @{ Settings = (New-LiveSetting '' @{ Cosmos__ContainerId = 'recipes' }) } @{} @() '' {
        Check 'case kept' ($S.Deployed.Container -ceq 'recipes') "$($S.Deployed.Container)"
    }
    Test-Case 'container with the longest name' @{ Settings = (New-LiveSetting '' @{ Cosmos__ContainerId = 'a' * 255 }) } @{} @() '' {
        Check 'kept' ($S.Deployed.Container -ceq 'a' * 255) "$($S.Deployed.Container)"
    }
    Test-Case 'container kept -WhatIf' @{ Settings = (New-LiveSetting '' @{ Cosmos__ContainerId = $container }) } @{ WhatIf = $true } @() '' { . $NoChange; . $ContainerKept }
    Test-Case 'all: container kept' @{ Settings = (New-LiveSetting '' @{ Cosmos__ContainerId = $container }) } @{ TenantId = $Tenant } @() '' $ContainerKept 'setup-all.ps1'
    foreach ($hostile in '../Recipes', 'a/b', 'a\b', 'a#b', 'a?b', "a`nb", 'a b', "a'; `$(calc)", "[concat('a')]", '-a', "${Kelvin}a", ('a' * 256)) {
        Test-Case "container hostile [$hostile]" @{ Settings = (New-LiveSetting '' @{ Cosmos__ContainerId = $hostile }) } @{} @() 'not a plain container name' {
            . $NoChange
            Check 'not quoted' (-not $text.Contains($hostile)) $text
        }
    }
    Test-Case 'container twice' @{ Settings = (New-LiveSetting '' @{ Cosmos__ContainerId = $container; 'Cosmos:ContainerId' = 'Recipes' }) } @{} @() 'twice, with its name written in two ways' $NoChange
    Test-Case 'container changed during -Confirm' @{ Settings = (New-LiveSetting '' @{ Cosmos__ContainerId = 'Recipes' }); Meanwhile = @{ Cosmos__ContainerId = $container }; MeanwhileAt = $DeployQuestion } @{ Confirm = $true } @() '' $ContainerKept -YesTo '.'

    # ----------------------------------------------- settings that the template does not know
    $unknown = @{ DatabaseUsage__SharedMegabytes = '45'; APPLICATIONINSIGHTS_CONNECTION_STRING = 'unknown-setting-word'; 'My:Setting' = 'a"b\c'; Some__Date = '2026-12-31T23:00:00Z' }
    Test-Case 'other settings kept' @{ Settings = (New-LiveSetting '' ($postgres + $unknown)) } @{} @() '' {
        # As text: ConvertFrom-Json would make a date of the last one here too.
        Check 'the date as it is written' ($S.Deployed.Other.Contains('"Some__Date":"2026-12-31T23:00:00Z"')) $S.Deployed.Other
        $sent = $S.Deployed.Other.Replace('2026-12-31T23:00:00Z', 'date') | ConvertFrom-Json -AsHashtable
        Check 'all four, unchanged, and no more' ($sent.Count -eq 4 -and $sent['Some__Date'] -ceq 'date' -and -not ($unknown.Keys | Where-Object { $_ -ne 'Some__Date' -and $sent[$_] -cne $unknown[$_] })) "$($sent.Keys)"
        Check 'named' ($text -like '*kept, though the template does not know them: *DatabaseUsage__SharedMegabytes*') $text
        Check 'says that none goes' ($text -like '*removed: none*' -and $text -like '*own preview does not show*') $text
    }
    Test-Case 'other settings kept -WhatIf' @{ Settings = (New-LiveSetting '' $unknown) } @{ WhatIf = $true } @() '' {
        . $NoChange
        Check 'named in the preview' ($text -like '*DatabaseUsage__SharedMegabytes*' -and $text -like '*own preview does not show*') $text
    }
    Test-Case 'other settings, monitoring on' @{ Settings = (New-LiveSetting '' $unknown) } @{ EnableMonitoring = $true } @() '' {
        $sent = $S.Deployed.Other | ConvertFrom-Json -AsHashtable
        Check 'not the one that the template sends then' ($sent.Count -eq 3 -and -not $sent.ContainsKey('APPLICATIONINSIGHTS_CONNECTION_STRING')) "$($sent.Keys)"
    }
    Test-Case 'other settings, none' @{ Settings = (New-LiveSetting '') } @{} @() '' { Check 'an empty object, not what was left over' ($S.Deployed.Other -ceq '{}') $S.Deployed.Other }
    Test-Case 'other settings, one without a value' @{ Settings = (New-LiveSetting '' @{ DatabaseUsage__SharedMegabytes = $null }) } @{} @() 'without its value' $NoChange
    Test-Case 'other settings, one set during -Confirm' @{ Settings = (New-LiveSetting ''); Meanwhile = @{ Late__One = 'x' }; MeanwhileAt = $DeployQuestion } @{ Confirm = $true } @() '' {
        Check 'kept' ($S.Deployed.Other -ceq '{"Late__One":"x"}') $S.Deployed.Other
    } -YesTo '.'
    Test-Case 'other settings quoted by a failed deployment' @{ Settings = (New-LiveSetting '' $unknown); DeployFails = $true } @{} @() '<hidden setting>' { Check 'the date is hidden' (-not $text.Contains('2026-12-31T23')) $text }

    # ------------------------------------------------ what the template decides, whatever is there
    $asTemplate = @{ Entra__ApiAudience = 'cid'; Entra__RequiredScope = 'recipes.access'; Cors__AllowedOrigins__0 = 'https://web.test' }
    $others = @{ Entra__ApiAudience = 'api://other-audience'; 'Entra:RequiredScope' = 'other.scope'; Cors__AllowedOrigins__0 = 'https://other-origin.test' }
    $site = @{ WebApps = @('recipe-vault-web-abc') }
    Test-Case 'fixed settings, as the template has them' ($site + @{ Settings = (New-LiveSetting '' $asTemplate) }) @{} @() '' { Check 'no warning' ($text -notlike '*get the one of the template*' -and $text -notlike '*App Service plan is*') $text }
    foreach ($a in @{}, @{ WhatIf = $true }) {
        Test-Case "fixed settings, others [$($a.Keys)]" ($site + @{ Settings = (New-LiveSetting '' $others); Plans = '[{"name":"recipe-vault-plan-abc","size":"B1"},{"name":"another","size":"P1"}]' }) $a @() '' {
            Check 'all three named' ($text -like '*get the one of the template: Entra__ApiAudience, Entra__RequiredScope, Cors__AllowedOrigins__0*') $text
            Check 'no value shown' ($text -notlike '*other-audience*' -and $text -notlike '*other.scope*' -and $text -notlike '*other-origin*') $text
            Check 'the size of the plan' ($text -like '*App Service plan is B1 now, and this sets it to F1*') $text
        }
    }
    Test-Case 'plans, list without an answer' @{ Plans = '' } @{} @() 'did not say which App Service plans' $NoChange

    # ------------------------------------------------ what is in the resource group already
    $live = @{ Cosmos__Endpoint = 'https://rv.documents.azure.com:443/'; Cosmos__DatabaseId = 'RecipeVaultDb'; Cosmos__ContainerId = 'Recipes' }
    $there = @{ WebApps = @('recipe-vault-web-abc', 'something-else'); Accounts = @('recipe-vault-cosmos-abc') }
    Test-Case 'the live set-up of 2 January 2027' ($there + @{ Settings = (New-LiveSetting $OtherId ($postgres + $live + $sharing + @{ Backup__PublicKey = $PublicKey; DeletedRecipes__Enabled = 'true' })) }) @{} @() '' {
        . $OnPostgres; . $PassedOn; . $DeletedOn
        Check 'key and owner' ($S.Deployed.BackupKey -ceq $PublicKey -and $S.DeployedOwner -ceq $OtherId)
        Check 'Cosmos DB stays in the template' ($S.Deployed.Cosmos -ceq 'true') $S.Deployed.Cosmos
        Check 'the Static Web App is left alone' ($S.Deployed.WebApp -ceq 'recipe-vault-web-abc' -and $text -like '*stays as it is, its GitHub link included*') $S.Deployed.WebApp
        Check 'nobody asked, no SQL' ($S.Prompts.Count -eq 0 -and $S.Sql.Count -eq 0)
        Check 'no setting goes' ($text -like '*removed: none*') $text
    }
    Test-Case 'resources, new site' @{ Group = $false; Site = $false } @{} @() '' {
        Check 'all are made' ($S.Deployed.Cosmos -ceq 'true' -and $S.Deployed.WebApp -ceq '') "$($S.Deployed.Cosmos) $($S.Deployed.WebApp)"
    }
    Test-Case 'resources, list without an answer' @{ ListFails = $true } @{} @() 'did not say' $NoChange
    Test-Case 'resources, two static web apps' @{ WebApps = @('recipe-vault-web-a', 'recipe-vault-web-b') } @{} @() 'more than one Static Web App' $NoChange
    Test-Case 'resources, Cosmos settings but no account' @{ Settings = (New-LiveSetting '' ($postgres + $live)) } @{} @() 'has no Cosmos DB account of this app' $NoChange
    Test-Case 'resources, on Postgres without an account' @{ Settings = (New-LiveSetting '' $postgres) } @{} @() '' { . $OnPostgres; Check 'none is made' ($S.Deployed.Cosmos -ceq 'false') $S.Deployed.Cosmos }

    # -------------------------------------------------- which database, when no API says it
    $NoSql = { Check 'nothing asked, no SQL' ($S.Prompts.Count -eq 0 -and $S.Sql.Count -eq 0) ($S.Sql -join '; ') }
    foreach ($gone in @{ Site = $false }, @{ Settings = (New-LiveSetting '') }) {
        Test-Case "web app or its settings gone [$($gone.Keys)], account there" ($there + $gone) @{} @() 'Say which one' { . $NoChange; . $NoSql }
        Test-Case "web app or its settings gone [$($gone.Keys)], Cosmos chosen" ($there + $gone) @{ Database = 'cosmos' } @() '' { . $OnCosmos; . $NoSql }
    }
    foreach ($other in @{ Database = 'Cosmos'; Settings = $postgres }, @{ Database = 'Postgres'; Settings = $live }) {
        foreach ($script in 'provision-azure.ps1', 'setup-all.ps1') {
            $a = @{ Database = $other.Database } + $(if ($script -eq 'setup-all.ps1') { @{ TenantId = $Tenant } } else { @{} })
            Test-Case "$script never moves a live API to $($other.Database)" ($there + @{ Settings = (New-LiveSetting '' $other.Settings) }) $a @() 'never moves it to another database' {
                Check 'nothing at Azure or GitHub' (-not ($changed -match '^(az|gh) ')) ($changed -join '; ')
                . $NoSql
            } $script
        }
    }
    Test-Case 'the same database named again' ($there + @{ Settings = (New-LiveSetting '' ($postgres + $live)) }) @{ Database = 'postgres' } @() '' { . $OnPostgres; . $NoSql }

    # ------------------------------------------------------------ a new site on PostgreSQL
    $pg = @{ Database = 'postgres' }
    $NewDatabase = {
        Check 'Postgres, with the new connection' ($S.Deployed.Provider -ceq 'Postgres' -and $S.Deployed.Connection -ceq $NewConnection) "$($S.Deployed.Provider)"
        Check 'the new key for the backups' ($S.Deployed.BackupKey -ceq $PublicKey) $S.Deployed.BackupKey
        Check 'set up as the owner, with a checked certificate' ($S.Owner -like "Host=$NeonHost;*neondb_owner*owner word*SSL Mode=VerifyFull;Channel Binding=Require") ($S.Owner -replace 'owner word', '***')
        Check 'line asked for with stars' ($S.Masked -eq 1)
        Check 'clipboard emptied' ($S.Sql -contains 'clipboard emptied')
    }
    Test-Case 'new site on Postgres' @{ Group = $false; Site = $false } $pg @($NeonLine) '' {
        . $NewDatabase
        Check 'no Cosmos DB' ($S.Deployed.Cosmos -ceq 'false') $S.Deployed.Cosmos
        Check 'key kept for the next time' ([IO.File]::ReadAllText((Join-Path $S.Home 'recipevault-backup/recipevault-backup-public-key.txt')) -ceq $PublicKey)
    }
    Test-Case 'all: new site on Postgres' @{ Group = $false; Site = $false } ($pg + @{ TenantId = $Tenant }) @($NeonLine) '' $NewDatabase 'setup-all.ps1'
    Test-Case 'new site on Postgres, account there' ($there + @{ Site = $false }) $pg @($NeonLine) '' { . $NewDatabase; Check 'the account stays in the template' ($S.Deployed.Cosmos -ceq 'true') }
    Test-Case 'new site on Postgres -WhatIf' @{ Site = $false } ($pg + @{ WhatIf = $true }) @() '' {
        . $NoChange; . $NoSql
        Check 'preview with a made-up connection' ($S.Deployed.Provider -ceq 'Postgres' -and $S.Deployed.Connection -ceq 'Host=preview.invalid')
    }
    Test-Case 'new site on Postgres, bad line' @{ Group = $false; Site = $false } $pg @('postgresql://x:{Password}@evil.example/recipevault'.Replace('{Password}', $MadeUpPassword)) 'not the address of a database at Neon' { . $NoChange; Check 'not sent' ($S.Sql -notcontains 'count') }
    Test-Case 'new site on Postgres, key not made' @{ Group = $false; Site = $false; KeyFails = $true } $pg @($NeonLine) 'key for the backups was not made' { . $NoChange; . $NoLookup }
    Test-Case 'new site on Postgres, tool gives no key' @{ Group = $false; Site = $false; NewKey = 'The private key is stored.' } $pg @($NeonLine) 'is not a public key' $NoChange
    Test-Case 'new site on Postgres, database in use, no' @{ Site = $false; Documents = 75 } $pg @($NeonLine, 'yes') 'Not confirmed' { . $NoChange; Check 'not touched' ($S.Sql -notcontains 'initialize') }
    Test-Case 'new site on Postgres, database in use, keep' @{ Site = $false; Documents = 75 } $pg @($NeonLine, 'keep') '' { . $NewDatabase; Check 'a second paste cannot be the answer' ($S.SqlAtPrompt -ceq 'typed input thrown away') $S.SqlAtPrompt; Check 'told how many' ($text -like '*holds 75 documents*') $text }
    Test-Case 'new site on Postgres, deployment refused' @{ Site = $false } ($pg + @{ Confirm = $true }) @($NeonLine) '' { . $NoChange; Check 'database not touched' ($S.Sql -notcontains 'initialize') }
    Test-Case 'new site on Postgres, deployment fails' @{ Site = $false; DeployFails = $true } $pg @($NeonLine) 'InvalidTemplate'

    # ------------------------------------------------------- where the sign-in values come from
    $variables = ConvertTo-Json @(@{ name = 'VITE_ENTRA_CLIENT_ID'; value = 'cid' }, @{ name = 'VITE_ENTRA_AUTHORITY'; value = $Authority },
        @{ name = 'VITE_ENTRA_KNOWN_AUTHORITY'; value = 'rvtest.ciamlogin.com' }, @{ name = 'VITE_ENTRA_API_SCOPE'; value = 's' }, @{ name = 'AZURE_WEBAPP_NAME'; value = 'x' })
    Test-Case 'sign-in values from GitHub' @{ NoEnvFile = $true; Variables = $variables } @{} @() '' { Check 'sent' ($S.Deployed.Authority -ceq $Authority); Check 'says so' ($text -like '*read from the variables of o/r*') $text }
    Test-Case 'sign-in values nowhere' @{ NoEnvFile = $true } @{} @() 'not found. Run ./scripts/setup-entra.ps1' $NoChange
    Test-Case 'sign-in values, a named file that is not there' @{ Variables = $variables } @{ EnvFile = (Join-Path $Root 'none.env') } @() 'not found. Run ./scripts/setup-entra.ps1' $NoChange
    $otherApp = @{ Settings = (New-LiveSetting '' @{ Entra__ClientId = 'another-app' }) }
    Test-Case 'sign-in of another app is not taken by accident' $otherApp @{} @() 'trusts another sign-in tenant or app' $NoChange
    Test-Case 'sign-in of another app on purpose' $otherApp @{ EnvFile = (Join-Path $Root '.env') } @() '' { Check 'warned' ($text -like '*users then have new accounts without their recipes*') $text }

    # ------------------------------------------------- setup-neon.ps1, for an API that is there
    $neon = @{ Script = 'setup-neon.ps1' }
    $onCosmos = $there + @{ Settings = (New-LiveSetting $OtherId ($live + @{ Database__Provider = 'Cosmos'; Late__One = 'x' })); Health = 'cosmos' }
    $onPostgres = $there + @{ Settings = (New-LiveSetting $OtherId ($live + @{ Database__Provider = 'Postgres'; Postgres__ConnectionString = $AppConnection; Backup__PublicKey = $PublicKey })); Health = 'postgres' }
    $OneWrite = { Check 'one write at Azure, and nothing else' ($changed.Count -eq 1 -and $changed[0] -like 'az webapp config appsettings set*--settings @-*') ($changed -join '; ') }
    Test-Case 'neon: prepare' $onCosmos @{} @($NeonLine) '' {
        . $OneWrite
        Check 'connection and key stored' ($S.Settings['Postgres__ConnectionString'] -ceq $NewConnection -and $S.Settings['Backup__PublicKey'] -ceq $PublicKey)
        Check 'still on Cosmos, the rest as it was' ($S.Settings['Database__Provider'] -ceq 'Cosmos' -and $S.Settings['Late__One'] -ceq 'x' -and $S.Settings['Publishing__OwnerUserId'] -ceq $OtherId)
        Check 'says so' ($text -like '*The API is well, on Cosmos*') $text
    } @neon
    Test-Case 'neon: prepare, not empty' ($onCosmos + @{ Documents = 1 }) @{} @($NeonLine) 'holds documents already' { . $NoChange; Check 'not touched' ($S.Sql -notcontains 'initialize') } @neon
    Test-Case 'neon: prepare, no provider named' ($there + @{ Settings = (New-LiveSetting '' $live) }) @{} @($NeonLine) 'Database__Provider is not set' { . $NoChange; . $NoSql } @neon
    Test-Case 'neon: prepare, on Postgres already' $onPostgres @{} @($NeonLine) 'uses PostgreSQL already' { . $NoChange; . $NoSql } @neon
    Test-Case 'neon: no API' @{ Site = $false } @{} @() 'There is no API' { . $NoChange; . $NoSql } @neon
    Test-Case 'neon: -WhatIf' $onCosmos @{ WhatIf = $true } @() '' { . $NoChange; . $NoSql } @neon
    $Offline = 'The API may have NO database now. Run this script again with -NewPassword, with the owner''s line ready.'
    $SaysOffline = { Check 'the error says what it means for the API' ($thrown -like "*$Offline*") $thrown }
    Test-Case 'neon: new password' $onPostgres @{ NewPassword = $true } @() '' {
        . $OneWrite
        Check 'stored, nobody asked' ($S.Settings['Postgres__ConnectionString'] -ceq $NewConnection -and $S.Prompts.Count -eq 0)
        Check 'changed as the app itself' ($S.Owner -ceq $AppConnection)
        Check 'says before the change what a stop means' ($text -like "*From here on*$Offline*done in the database*") $text
        Check 'key kept' ($S.Settings['Backup__PublicKey'] -ceq $PublicKey)
    } @neon
    Test-Case 'neon: new password, the old one does not work' ($onPostgres + @{ OldPasswordFails = $true }) @{ NewPassword = $true } @($NeonLine) '' { . $OneWrite; Check 'changed as the owner' ($S.Owner -like '*neondb_owner*') } @neon
    Test-Case 'neon: new password, line of another database' ($onPostgres + @{ OldPasswordFails = $true }) @{ NewPassword = $true } @($NeonLine.Replace('made-up', 'other-one')) 'another database than the one the app uses' { . $NoChange; . $SaysOffline } @neon
    Test-Case 'neon: new password, mistyped line' ($onPostgres + @{ OldPasswordFails = $true }) @{ NewPassword = $true } @('postgresql://x') 'Nothing was sent.' { . $NoChange; . $SaysOffline } @neon
    Test-Case 'neon: new password, wrong rights' ($onPostgres + @{ WrongRights = $true }) @{ NewPassword = $true } @() 'does not have the rights' {
        . $NoChange
        Check 'the owner is not asked, and the API is not said to be down' ($S.Prompts.Count -eq 0 -and $thrown -notlike "*$Offline*") $thrown
    } @neon
    Test-Case 'neon: new password on Cosmos' $onCosmos @{ NewPassword = $true } @() 'does not use PostgreSQL' { . $NoChange; . $NoSql } @neon
    Test-Case 'neon: new password, not stored' ($onPostgres + @{ SetFails = $true }) @{ NewPassword = $true } @() 'has NO database until this is done' $null @neon
    Test-Case 'neon: new password, not read back' ($onPostgres + @{ SetLies = $true }) @{ NewPassword = $true } @() 'reading them back gave something else' $null @neon
    foreach ($health in '', 'cosmos') {
        $state = $onPostgres.Clone(); $state.Health = $health
        Test-Case "neon: new password, health [$health]" $state @{ NewPassword = $true } @() 'has not said for long enough that it is well' $null @neon
    }

    # ---------------------------------------------- Azure's errors, which here quote every setting
    foreach ($mode in @{ Name = 'full'; Arguments = $set }, @{ Name = 'only'; Arguments = $only }) {
        $state = New-LiveSetting '' $sharing
        Test-Case "$($mode.Name) failed read quotes the settings" @{ Settings = $state; LiveFails = $true } $mode.Arguments $yes 'message is left out' $NoChange
        Test-Case "$($mode.Name) read is not JSON" @{ Settings = $state; LiveGarbled = $true } $mode.Arguments $yes 'is not JSON' $NoChange
    }
    Test-Case 'full deployment fails and quotes the settings' @{ Settings = (New-LiveSetting $OtherId $sharing); DeployFails = $true } @{} @() '<hidden setting>'
    Test-Case 'only set fails and quotes the settings' @{ Settings = (New-LiveSetting $OtherId $sharing); SetFails = $true } $only ($yes + 'replace') '<hidden setting>'

    # --------------------------------------------------------------------- input that is refused
    foreach ($script in 'provision-azure.ps1', 'setup-all.ps1') {
        $a = if ($script -eq 'setup-all.ps1') { @{ TenantId = $Tenant } } else { @{} }
        Test-Case "$script report address with a Kelvin sign" @{} ($a + @{ SharingReportEmail = "${Kelvin}im@example.com" }) @() 'must be a plain email address' { . $NoChange; Check 'nothing was called' ($S.Calls.Count -eq 0) } $script
    }
    Test-Case 'authority with a Kelvin sign' @{ Settings = [ordered]@{ Entra__Authority = $Authority.Replace('rvtest', "rv$Kelvin") } } $only $yes 'tenant is not known' $NoChange
    foreach ($other in @{ SharingReportEmail = $Report }, @{ SharingReportEmail = '' }, @{ EnableMonitoring = $true }, @{ AlertEmail = 'alert@example.com' }, @{ Location = 'westus2' }, @{ EnvFile = 'x' }) {
        foreach ($which in 'SetPublishingOwner', 'ClearPublishingOwner') {
            Test-Case "only with -$($other.Keys) '$($other.Values)' and -$which" @{} ($other + @{ $which = $true; PublishingOwnerOnly = $true }) $yes "cannot be used with -$($other.Keys)" { . $NoChange; Check 'nothing was called' ($S.Calls.Count -eq 0) }
        }
    }

    # ------------------------------------------------------------- the owner, without a deployment
    $onlyThat = { Check 'only that setting, no deployment, no GitHub' ($changed.Count -eq 1 -and -not ($S.Calls -like 'gh *')) ($S.Calls -join '; ') }
    Test-Case 'only sets' @{} $only $yes '' {
        . $onlyThat
        Check 'stored' ($S.Settings['Publishing__OwnerUserId'] -ceq $UserId)
        Check 'through standard input' ($S.Stdin -contains "Publishing__OwnerUserId=$UserId")
    }
    Test-Case 'only replaces' @{ Settings = (New-LiveSetting $OtherId) } $only ($yes + 'replace') '' { . $onlyThat; Check 'stored' ($S.Settings['Publishing__OwnerUserId'] -ceq $UserId) }
    Test-Case 'only same: no restart' @{ Settings = (New-LiveSetting $UserId) } $only $yes '' $NoChange
    Test-Case 'only clears' @{ Settings = (New-LiveSetting $OtherId) } @{ ClearPublishingOwner = $true; PublishingOwnerOnly = $true } @() '' { . $onlyThat; Check 'gone' (-not $S.Settings.Contains('Publishing__OwnerUserId')) }
    Test-Case 'only clears when off' @{} @{ ClearPublishingOwner = $true; PublishingOwnerOnly = $true } @() '' $NoChange
    Test-Case 'only -WhatIf' @{ Settings = (New-LiveSetting $OtherId) } ($only + @{ WhatIf = $true }) ($yes + 'replace') '' { . $NoChange; . $LookupSkipped }
    Test-Case 'only set fails and quotes the ID' @{ SetFails = $true } $only $yes '<hidden setting>'
    Test-Case 'only read back differs' @{ SetLies = $true } $only $yes 'reading it back gave something else'
    Test-Case 'only without a site' @{ Site = $false } $only $yes 'There is no API' $NoChange
    Test-Case 'only without a tenant in the authority' @{ Settings = [ordered]@{ Entra__Authority = 'https://login.microsoftonline.com/common' } } $only $yes 'tenant is not known' $NoChange
    Test-Case 'only alone' @{} @{ PublishingOwnerOnly = $true } @() 'needs -SetPublishingOwner' $NoChange
    Test-Case 'set and clear' @{} @{ SetPublishingOwner = $true; ClearPublishingOwner = $true } @() 'not both' $NoChange

    # ------------------------------ setup-all.ps1, with the real setup-entra.ps1 and provision-azure.ps1
    $all = @{ Script = 'setup-all.ps1' }
    Test-Case 'all: new site' @{ Group = $false; Site = $false; Environments = '' } @{ TenantId = $Tenant; SetPublishingOwner = $true; Deploy = $true; SharingReportEmail = 'report@example.com' } @() '' {
        Check 'redirect added' ([bool]($S.Bodies -like '*https://web.test/redirect.html*'))
        Check 'deploy started last' ($S.Calls[-1] -eq 'gh workflow run ci.yml --repo o/r --ref main --raw-field deploy=both') $S.Calls[-1]
        Check 'sharing address passed on' ($env:RV_SHARING_REPORT_EMAIL -eq 'report@example.com')
        Check 'owner command at the end' ($result.Text.TrimEnd() -like "*After the owner's first sign-in to the site: ./scripts/provision-azure.ps1 -ResourceGroup 'rg-recipevaultapp' -SetPublishingOwner -PublishingOwnerOnly") $text
    } @all
    Test-Case 'all: live site with an owner, nothing extra' @{ Settings = (New-LiveSetting $OtherId) } @{ TenantId = $Tenant } @() '' {
        Check 'owner kept' ($S.DeployedOwner -ceq $OtherId) $S.DeployedOwner
        Check 'not deployed' (-not ($S.Calls -like 'gh workflow run*'))
        Check 'the command is printed' ($text -like '*gh workflow run ci.yml --repo o/r*') $text
    } @all
    Test-Case 'all: live site, set the owner' @{} @{ TenantId = $Tenant; SetPublishingOwner = $true; UseDeviceCode = $true } $yes '' {
        Check 'owner set' ($S.DeployedOwner -ceq $UserId) $S.DeployedOwner
        Check 'device code passed on' ([bool]($S.Calls -like 'Connect*User.Read.All*device=True'))
    } @all
    Test-Case 'all: owner refused stops before Azure' @{} @{ TenantId = $Tenant; SetPublishingOwner = $true } @('owner@example.com', 'no') 'Not confirmed' {
        Check 'nothing at Azure or GitHub' (-not ($changed -match '^(az|gh) ')) ($changed -join '; ')
    } @all
    Test-Case 'all: -WhatIf' @{} @{ TenantId = $Tenant; SetPublishingOwner = $true; WhatIf = $true } @() '' $NoChange @all
}

function Test-NativeCall {
    <# Invoke-Native with a real program: the arguments and the bytes of standard input it gets. #>
    $CaseName = 'native call'
    if ($CaseName -notlike $Filter) { return }
    $script:Cases++
    . (Join-Path $Root 'scripts/common.ps1')
    $reader = Join-Path $Root 'reader.ps1'
    [IO.File]::WriteAllText($reader, '$m = [IO.MemoryStream]::new(); [Console]::OpenStandardInput().CopyTo($m); ConvertTo-Json -Compress @([Convert]::ToHexString($m.ToArray()); $args)')
    $sent = '--settings', '@-', 'two words', 'a"b', "it's", 'a[b]=false', 'x&y|z', '$HOME', '?per_page=100'
    # Encodings that a shell may be set to, and that would put other bytes before or between the letters.
    foreach ($encoding in [Text.UnicodeEncoding]::new(), [Text.UTF8Encoding]::new($true)) {
        $OutputEncoding = $encoding
        $got = @(Invoke-Native -InputText 'A__B=c' ([Environment]::ProcessPath) -NoProfile -File $reader @sent | ConvertFrom-Json)
        Check 'bytes on standard input' ($got[0] -cmatch '\A415F5F423D63(0D)?0A\z') $got[0]
        Check 'arguments' ((($got | Select-Object -Skip 1) -join "`n") -ceq ($sent -join "`n")) ($got -join '; ')
    }
}

function Test-HiddenConnection {
    <# The password by itself is hidden too, in every form it can be pasted in and as JSON writes it. #>
    $CaseName = 'hidden connection'
    if ($CaseName -notlike $Filter) { return }
    $script:Cases++
    . (Join-Path $Root 'scripts/live-settings.ps1')
    $plain = 'made-up\word'
    foreach ($form in "Host=h;Password=$plain;Port=1", "password = $plain", "Host=h;PWD='$plain'", "Host=h;Password=`"$plain`"", "postgresql://u:$plain@h/d") {
        $hidden = @(Get-HiddenConnectionPart $form)
        foreach ($quoted in $form, $plain, $plain.Replace('\', '\\')) {
            $shown = Hide-Text "error near <$quoted>" $hidden
            Check "hidden in [$form]" ($shown -ceq 'error near <<hidden setting>>') $shown
        }
    }
    $hidden = @(Get-HiddenSetting ($NothingLive + @{} | ForEach-Object { $_.Other = [ordered]@{ A = 'made"up-secret' }; $_ }))
    foreach ($quoted in 'made"up-secret', 'made\"up-secret') {
        $shown = Hide-Text "error near <$quoted>" $hidden
        Check 'another setting, also as JSON writes it' ($shown -ceq 'error near <<hidden setting>>') $shown
    }
    Check 'nothing to hide without one' (@(Get-HiddenConnectionPart '').Count -eq 0)
}

function Test-NeonLine {
    <# What is taken for the line from Neon, and what is refused, without quoting it. #>
    $CaseName = 'line from Neon'
    if ($CaseName -notlike $Filter) { return }
    $script:Cases++
    . (Join-Path $Root 'scripts/common.ps1')
    . (Join-Path $Root 'scripts/postgres-sql.ps1')
    . (Join-Path $Root 'scripts/neon.ps1')
    foreach ($good in $NeonLine, " psql '$NeonLine' ", $NeonLine.Replace('.us-east-2', '.c-3.us-east-2'), $NeonLine.Replace('postgresql:', 'postgres:')) {
        $got = Get-NeonConnection $good
        Check 'taken, with a checked certificate' ($got -match '\AHost=ep-made-up-123456\.(c-3\.)?us-east-2\.aws\.neon\.tech;Database=recipevault;Username=neondb_owner;Password="?owner word"?;SSL Mode=VerifyFull;Channel Binding=Require\z') ($got -replace 'owner word', '***')
    }
    $bad = [ordered]@{
        'pooled' = $NeonLine.Replace('-123456', '-123456-pooler'); 'other host' = $NeonLine.Replace($NeonHost, "$NeonHost.evil.example")
        'host in the user' = $NeonLine.Replace('neondb_owner', "$NeonHost%2F"); 'port' = $NeonLine.Replace('.tech/', '.tech:6432/')
        'no password' = $NeonLine.Replace(':owner%20word', ''); 'stars' = $NeonLine.Replace('owner%20word', '****')
        'weaker' = $NeonLine.Replace('sslmode=require', 'sslmode=disable'); 'more options' = "$NeonLine&options=-c%20x"
        'the app''s own role' = $NeonLine.Replace('neondb_owner', 'recipevault_app'); 'no database' = $NeonLine.Replace('/recipevault', '/')
        'database with a ;' = $NeonLine.Replace('/recipevault', '/a%3BHost=evil'); 'nothing' = ''; 'a command' = '$(calc)'; 'web address' = $NeonLine.Replace('postgresql:', 'https:')
    }
    foreach ($name in $bad.Keys) {
        $message = ''
        try { $null = Get-NeonConnection $bad[$name] } catch { $message = $_.Exception.Message }
        Check "refused: $name" ($message -like '*Nothing was sent.') $message
        Check "not quoted: $name" ($message -notlike '*owner%20word*' -and $message -notlike '*owner word*') $message
    }
}

function Test-TemplateSettings {
    <# The names in live-settings.ps1 are those that main.bicep sends. One that is missing there would be sent twice, one too many lost. #>
    $CaseName = 'settings of the template'
    if ($CaseName -notlike $Filter) { return }
    $script:Cases++
    . (Join-Path $Root 'scripts/live-settings.ps1')
    $template = [IO.File]::ReadAllText((Join-Path (Split-Path -Parent $Scripts) 'infra/main.bicep'))
    $sent = @([regex]::Matches($template, "(?m)^\s+name: '([A-Z][A-Za-z]*_\w+)'") | ForEach-Object { $_.Groups[1].Value } | Sort-Object)
    $listed = @($TemplateSettings + $CosmosSettings + $MonitoringSettings | Sort-Object)
    Check 'the same names' ($sent.Count -gt 15 -and ($sent -join ' ') -ceq ($listed -join ' ')) "template: $($sent -join ' ') / script: $($listed -join ' ')"
    Check 'the scope and the size of the plan' ($template.Contains("param entraRequiredScope string = '$TemplateScope'") -and $template.Contains("param appServiceSkuName string = '$TemplatePlanSize'"))
    Check 'the names of the resources' ($template.Contains("param appName string = 'recipe-vault'") -and $template.Contains('${appName}-web-') -and $template.Contains('${appName}-cosmos-') -and $template.Contains('${appName}-plan-'))
}

function Test-DeploymentVariable {
    <# Every variable that provision-azure.ps1 sets for the deployment is read in main.bicepparam. az is a stand-in here, so nothing else would notice. #>
    $CaseName = 'variables of the deployment'
    if ($CaseName -notlike $Filter) { return }
    $script:Cases++
    $script = [IO.File]::ReadAllText((Join-Path $Root 'scripts/provision-azure.ps1'))
    $parameters = [IO.File]::ReadAllText((Join-Path (Split-Path -Parent $Scripts) 'infra/main.bicepparam'))
    $set = @([regex]::Matches($script, '(?m)^\s*\$env:(RV_\w+)\s*=') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
    # Only in a param line: a comment that names it passes nothing on.
    $read = @([regex]::Matches($parameters, "(?m)^param \w+ = .*readEnvironmentVariable\('(RV_\w+)'") | ForEach-Object { $_.Groups[1].Value })
    $lost = @($set | Where-Object { $_ -notin $read })
    Check 'each one is read in main.bicepparam' ($set.Count -gt 10 -and $lost.Count -eq 0) "not read: $($lost -join ', ')"
}

function Test-Source {
    <# Every setup script parses, and none uses the form of ForEach-Object that obeys -WhatIf and -Confirm. #>
    $CaseName = 'source'
    $files = @(Get-ChildItem -LiteralPath (Join-Path $Root 'scripts') -Filter '*.ps1')
    Check 'scripts found' ($files.Count -ge 5) "$($files.Count)"
    foreach ($file in $files) {
        $errors = $null
        $tree = [Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$null, [ref]$errors)
        Check "$($file.Name) parses" ($errors.Count -eq 0) ($errors -join '; ')
        $short = @($tree.FindAll({ $args[0] -is [Management.Automation.Language.CommandAst] }, $true) | Where-Object {
                $_.GetCommandName() -in 'ForEach-Object', '%', 'foreach' -and
                -not ($_.CommandElements | Where-Object { $_ -is [Management.Automation.Language.ScriptBlockExpressionAst] }) })
        Check "$($file.Name) gives ForEach-Object a script block" ($short.Count -eq 0) (($short | ForEach-Object { "line $($_.Extent.StartLineNumber): $($_.Extent.Text)" }) -join '; ')
    }
}

$started = [Diagnostics.Stopwatch]::StartNew()
$EnvText = @(
    'VITE_ENTRA_CLIENT_ID=cid'
    "VITE_ENTRA_AUTHORITY=$Authority"
    'VITE_ENTRA_KNOWN_AUTHORITY=rvtest.ciamlogin.com'
    'VITE_ENTRA_API_SCOPE=api://cid/recipes.access'
) -join "`n"
# No hyphen in the name: errors show this path, and "-a" in it, by chance, looked like the hostile name '-a' being quoted.
$Root = Join-Path ([IO.Path]::GetTempPath()) "rvprovisiontest$([guid]::NewGuid().ToString('N'))"
# What the scripts set in this process, put back at the end for whoever runs this in their own shell.
$before = @{}
Get-ChildItem Env: | Where-Object { $_.Name -in 'PATH', 'PSModulePath' -or $_.Name -like 'RV_*' } | ForEach-Object { $before[$_.Name] = $_.Value }
try {
    $null = New-Item -ItemType Directory -Path (Join-Path $Root 'scripts'), (Join-Path $Root 'modules/Microsoft.Graph.Authentication')
    Get-ChildItem -LiteralPath $Scripts -Filter '*.ps1' | Where-Object { $_.Name -notlike 'test_*' } | Copy-Item -Destination (Join-Path $Root 'scripts')
    [IO.File]::WriteAllText((Join-Path $Root 'bad.env'), $EnvText.Replace('ciamlogin.com/1', 'example.com/1'))
    # Empty: setup-entra.ps1 requires the module by name, and the stand-ins are what it then calls.
    [IO.File]::WriteAllText((Join-Path $Root 'modules/Microsoft.Graph.Authentication/Microsoft.Graph.Authentication.psm1'), '')

    $env:PATH = ''
    $env:PSModulePath = (Join-Path $Root 'modules') + [IO.Path]::PathSeparator + (Join-Path $PSHOME 'Modules')
    $CaseName = 'isolation'
    $real = @(Get-Command az, gh, git -CommandType Application -ErrorAction Ignore) + @(Get-Module -ListAvailable Microsoft.Graph* | Where-Object { -not $_.ModuleBase.StartsWith($Root) })
    Check 'the real az, gh, git and Graph cannot be found' ($real.Count -eq 0) ($real -join '; ')
    if ($real.Count -eq 0) {
        Test-Source
        Test-NativeCall
        Test-HiddenConnection
        Test-NeonLine
        Test-TemplateSettings
        Test-DeploymentVariable
        [IO.File]::WriteAllText((Join-Path $Root 'scripts/postgres-sql.ps1'), $SqlStandIn.ToString())
        [IO.File]::AppendAllText((Join-Path $Root 'scripts/neon.ps1'), $TypedStandIn.ToString())
        Invoke-AllCase
    }
} finally {
    Get-ChildItem Env: | Where-Object { $_.Name -like 'RV_*' } | ForEach-Object { [Environment]::SetEnvironmentVariable($_.Name, $null) }
    foreach ($name in $before.Keys) { [Environment]::SetEnvironmentVariable($name, $before[$name]) }
    if (Test-Path -LiteralPath $Root) { Remove-Item -LiteralPath $Root -Recurse -Force }
}

Write-Host "$script:Cases cases: $script:Passed checks passed, $script:Failed failed, in $([int]$started.Elapsed.TotalSeconds) s"
if ($script:Cases -eq 0) { Write-Host 'No case ran.' }
if ($script:Failed -gt 0 -or $script:Cases -eq 0) { exit 1 }

# SPDX-License-Identifier: MPL-2.0
# What a test environment records about itself, and the driver for the Setup window.
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'

# ---- Where are we? ----

function Get-LabKind {
    # Windows Sandbox discards everything, so its fixed account is proof enough.
    if ($env:USERNAME -eq 'WDAGUtilityAccount') { return 'sandbox' }
    $marker = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\WayfinchLab' -ErrorAction SilentlyContinue
    $kind = if ($marker -and $marker.PSObject.Properties['Kind']) { $marker.Kind }
    if ($env:USERNAME -ne 'lab-tester') { return $null }
    if ($kind -eq 'physical') { return $kind }
    if ($kind -in 'clean', 'coexistence' -and (Get-CimInstance Win32_ComputerSystem).Model -eq 'Virtual Machine') { return $kind }
    return $null
}

function Assert-LabGuest {
    $kind = Get-LabKind
    if (-not $kind) { throw 'This is not a Wayfinch test environment. Nothing was run.' }
    return $kind
}

# ---- Snapshot. Reads names, versions and choices, never profile contents. ----

function Read-LabKey([string]$Path) {
    $key = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
    if (-not $key) { return $null }
    $values = @{}
    foreach ($name in $key.GetValueNames()) { $values[$name] = $key.GetValue($name) }
    return $values
}

function Get-LabValue($Values, [string]$Name) {
    if ($null -ne $Values -and $Values.ContainsKey($Name)) { return $Values[$Name] }
    return $null
}

function Get-LabDefaults {
    # The association Windows uses, by scheme or extension. UserChoiceLatest is the newer store.
    $shell = 'HKCU:\Software\Microsoft\Windows'
    $places = [ordered]@{}
    foreach ($scheme in 'http', 'https') { $places[$scheme] = "$shell\Shell\Associations\UrlAssociations\$scheme" }
    foreach ($type in '.htm', '.html', '.pdf') { $places[$type] = "$shell\CurrentVersion\Explorer\FileExts\$type" }
    $found = [ordered]@{}
    foreach ($name in $places.Keys) {
        $older = Get-LabValue (Read-LabKey "$($places[$name])\UserChoice") 'ProgId'
        $newer = Get-LabValue (Read-LabKey "$($places[$name])\UserChoiceLatest\ProgId") 'ProgId'
        $found[$name] = "$older|$newer"
    }
    return $found
}

function Get-LabShortcuts([string[]]$Folders, [string]$Pattern) {
    foreach ($folder in $Folders) {
        Get-ChildItem -LiteralPath $folder -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue |
            Where-Object { $_.BaseName -like $Pattern } | ForEach-Object { $_.Name }
    }
}

function Get-LabProduct($Product, [string]$LocalAppData, [string[]]$ShortcutFolders) {
    if ($Product.PSObject.Properties['pending']) { return [ordered]@{ pending = $Product.pending } }
    $root = Join-Path $LocalAppData $Product.installFolder
    $browser = Join-Path $root $Product.browser
    $software = 'HKCU:\Software'
    $uninstall = Read-LabKey "$software\Microsoft\Windows\CurrentVersion\Uninstall\$($Product.uninstallKey)"
    $registered = Read-LabKey "$software\RegisteredApplications"
    $names = @(if ($registered) { $registered.Keys | Where-Object { $_ -like $Product.registeredName } | Sort-Object })
    $classes = @(Get-LabClassNames | Where-Object { $_ -like $Product.progId } | Sort-Object)
    $fileVersion = if (Test-Path -LiteralPath $browser) { (Get-Item -LiteralPath $browser).VersionInfo.FileVersion }
    return [ordered]@{
        folder     = Test-Path -LiteralPath $root
        browser    = Test-Path -LiteralPath $browser
        fileVersion = $fileVersion
        listed     = $null -ne $uninstall
        version    = Get-LabValue $uninstall 'DisplayVersion'
        registered = $names
        progIds    = $classes
        shortcuts  = @(Get-LabShortcuts $ShortcutFolders $Product.shortcuts | Sort-Object)
        profile    = Test-Path -LiteralPath (Join-Path $LocalAppData $Product.profile)
    }
}

function Get-LabClassNames { Get-ChildItem -LiteralPath 'HKCU:\Software\Classes' -ErrorAction SilentlyContinue | ForEach-Object { $_.PSChildName } }

function Get-LabAccount {
    # whoami also lists a filtered administrator group, which .NET leaves out.
    $groups = @(& "$env:SystemRoot\System32\whoami.exe" /groups /fo csv /nh | ConvertFrom-Csv -Header name, type, sid, attributes | ForEach-Object { $_.sid })
    if ($LASTEXITCODE -or $groups.Count -lt 3) { throw 'Could not read the account''s groups' }
    return [ordered]@{
        administrator = $groups -contains 'S-1-5-32-544'
        elevated      = @($groups | Where-Object { $_ -in 'S-1-16-12288', 'S-1-16-16384' }).Count -gt 0
    }
}

function Get-LabSnapshot($Products, [string]$LocalAppData = $env:LOCALAPPDATA, [string[]]$ShortcutFolders) {
    if (-not $ShortcutFolders) {
        $ShortcutFolders = [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('DesktopDirectory')
    }
    $windows = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $found = [ordered]@{}
    foreach ($entry in $Products.PSObject.Properties) {
        $found[$entry.Name] = Get-LabProduct $entry.Value $LocalAppData $ShortcutFolders
    }
    return [ordered]@{
        windows  = "$($windows.EditionID) $($windows.DisplayVersion) $($windows.CurrentBuild).$($windows.UBR)"
        account  = Get-LabAccount
        defaults = Get-LabDefaults
        products = $found
    }
}

function Same($Left, $Right) {
    return (ConvertTo-Json $Left -Depth 6 -Compress) -ceq (ConvertTo-Json $Right -Depth 6 -Compress)
}

function Compare-LabSnapshot($Before, $After, [string]$Scenario, [string]$Kind, [string]$Version) {
    function Check([string]$Name, [bool]$Passed) { [ordered]@{ name = $Name; passed = $Passed } }
    if ($Kind -ne 'sandbox') {
        Check 'Standard account, not elevated' (-not $After.account.administrator -and -not $After.account.elevated)
    }
    Check 'Default app choices unchanged' (Same $Before.defaults $After.defaults)
    foreach ($name in $After.products.Keys) {
        if ($name -ne 'preview') { Check "Left alone: $name" (Same $Before.products[$name] $After.products[$name]) }
    }
    $old, $new = $Before.products.preview, $After.products.preview
    if ($Scenario -in 'Install', 'Update') {
        Check 'Browser file present' $new.browser
        Check "Listed in Installed apps as $Version" ($new.listed -and $new.version -eq $Version)
        Check 'Registered as a browser' ($new.registered.Count -eq 1 -and $new.progIds.Count -eq 1)
        Check 'Start menu entries present' ($new.shortcuts.Count -ge 2)
    }
    if ($Scenario -eq 'Uninstall') {
        Check 'Program folder removed' (-not $new.folder)
        Check 'Windows entries removed' (-not $new.listed -and $new.registered.Count -eq 0 -and $new.progIds.Count -eq 0)
        Check 'Shortcuts removed' ($new.shortcuts.Count -eq 0)
    }
    if ($old.profile) { Check 'Profile folder kept' $new.profile }
}

# ---- Setup window. The caller names the process, so this can never find another Setup by title. ----

function Get-SetupElements([int[]]$ProcessId) {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $scope = [Windows.Automation.TreeScope]
    $all = [Windows.Automation.Condition]::TrueCondition
    foreach ($id in $ProcessId) {
        $mine = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ProcessIdProperty), $id
        foreach ($window in [Windows.Automation.AutomationElement]::RootElement.FindAll($scope::Children, $mine)) {
            $window
            try { $window.FindAll($scope::Descendants, $all) } catch [Windows.Automation.ElementNotAvailableException] { }
        }
    }
}

function Get-SetupLabel($Element) {
    # A page change can leave a control without a name.
    try { return ([string]$Element.Current.Name).Replace('&', '') } catch [Windows.Automation.ElementNotAvailableException] { return '' }
}

# $Find returns the current process IDs, because an installed Setup continues in a temporary copy.
function Wait-SetupPage([scriptblock]$Find, [string]$Heading, [int]$Seconds = 60) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        $labels = @(Get-SetupElements @(& $Find) | ForEach-Object { Get-SetupLabel $_ } | Where-Object { $_ })
        if ($labels -contains $Heading) { return }
        # Setup offers these only when something went wrong.
        if ($labels -contains 'Try again' -or $labels -contains 'Check again') { throw "Setup stopped. It showed: $($labels -join ' / ')" }
        Start-Sleep -Milliseconds 250
    } while ($clock.Elapsed.TotalSeconds -lt $Seconds)
    throw "Setup did not show '$Heading' within $Seconds seconds. It showed: $($labels -join ' / ')"
}

function Invoke-SetupButton([scriptblock]$Find, [string]$Name) {
    # Setup paints its own buttons. This client sees them as panes without a click action, so
    # match the window class and send the message Windows uses to click a button.
    $found = @(Get-SetupElements @(& $Find) | Where-Object {
        (Get-SetupLabel $_) -ceq $Name -and $_.Current.IsEnabled -and $_.Current.ClassName -like 'WindowsForms*.BUTTON.*'
    })
    if ($found.Count -ne 1) { throw "Expected one '$Name' button in Setup, found $($found.Count)" }
    if (-not ('WayfinchLab.Window' -as [type])) {
        Add-Type -Namespace WayfinchLab -Name Window -MemberDefinition '[DllImport("user32.dll", SetLastError = true)] public static extern bool PostMessage(IntPtr window, int message, IntPtr w, IntPtr l);'
    }
    $click = 0xF5 # BM_CLICK
    if (-not [WayfinchLab.Window]::PostMessage([IntPtr]$found[0].Current.NativeWindowHandle, $click, [IntPtr]::Zero, [IntPtr]::Zero)) {
        throw "Could not click '$Name' in Setup"
    }
}

function Invoke-SetupScenario([scriptblock]$Find, [string]$Scenario, [int]$Seconds = 900) {
    $steps = @{
        Install   = 'Install Wayfinch', 'Install', 'Wayfinch is installed'
        Update    = 'Update Wayfinch', 'Update', 'Wayfinch is updated'
        Uninstall = 'Uninstall Wayfinch?', 'Uninstall', 'Wayfinch is uninstalled'
    }[$Scenario]
    Wait-SetupPage $Find $steps[0]
    Invoke-SetupButton $Find $steps[1]
    Wait-SetupPage $Find $steps[2] $Seconds
    Invoke-SetupButton $Find 'Close'
}

Export-ModuleMember -Function Assert-LabGuest, Get-LabSnapshot, Compare-LabSnapshot, Invoke-SetupScenario, Wait-SetupPage, Invoke-SetupButton

# SPDX-License-Identifier: MPL-2.0
# Tests the lab without Hyper-V, elevation or changes to Windows.
#   powershell -ExecutionPolicy Bypass -File windows\lab\test-lab.ps1
# Virtual machine commands are replaced with fakes that record calls. The Setup driver
# runs against the real Setup window with synthetic actions, on a desktop that is never shown.
# -SkipSetupWindow leaves that part out. It needs Python and the .NET Framework compiler.
param([switch]$SkipSetupWindow)
$ErrorActionPreference = 'Stop'
$script:passed = 0
$script:failed = 0

function Test([string]$Name, [scriptblock]$Body) {
    try { & $Body; $script:passed++; "ok   $Name" } catch { $script:failed++; "FAIL $Name`n     $($_.Exception.Message)`n     $($_.InvocationInfo.PositionMessage)" }
}
function Expect([bool]$Value, [string]$What) { if (-not $Value) { throw "Expected: $What" } }
function Refuses([string]$Pattern, [scriptblock]$Body) {
    try { $null = & $Body } catch { if ($_.Exception.Message -match $Pattern) { return }; throw "Wrong refusal: $($_.Exception.Message)" }
    throw "Expected a refusal matching: $Pattern"
}

$scratch = Join-Path ([IO.Path]::GetTempPath()) "wayfinch-lab-test-$([guid]::NewGuid().ToString('N'))"
$null = New-Item -ItemType Directory -Path $scratch
$scratch = (Get-Item -LiteralPath $scratch).FullName
$realDrive = $env:SystemDrive
$repository = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).ProviderPath
try {
    # First, because lab.ps1 loads its own copy of the module and would drop the fakes below.
    Test 'Build waits for the owner to accept the Windows license' {
        Refuses 'license terms' { & (Join-Path $PSScriptRoot 'lab.ps1') Build -Root 'E:\WayfinchLab' -WindowsIso 'none.iso' }
    }
    Import-Module (Join-Path $PSScriptRoot 'lab.psm1') -Force
    $lab = Get-Module lab
    Import-Module (Join-Path $PSScriptRoot 'guest\guest.psm1') -Force
    $guest = Get-Module guest
    $products = Get-Content (Join-Path $PSScriptRoot 'products.json') -Raw | ConvertFrom-Json

    Test 'Every script parses' {
        foreach ($file in Get-ChildItem $PSScriptRoot -Recurse -Include *.ps1, *.psm1) {
            $errors = $null
            $null = [Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$null, [ref]$errors)
            Expect ($errors.Count -eq 0) "$($file.Name) has no syntax errors"
        }
    }

    # ---- Refusals that protect this PC ----
    Test 'The system drive, whole drives, relative paths and checkouts are refused' {
        Refuses 'Keep lab files off' { Assert-LabRoot "$realDrive\WayfinchLab" -Create }
        Refuses 'not a whole drive' { Assert-LabRoot 'E:\' -Create }
        Refuses 'full local path' { Assert-LabRoot 'lab' -Create }
        Refuses 'full local path' { Assert-LabRoot '\\server\share\lab' -Create }
        $env:SystemDrive = 'Q:'
        try { Refuses 'outside a Git checkout' { Assert-LabRoot (Join-Path $repository 'target\lab') -Create } } finally { $env:SystemDrive = $realDrive }
    }
    Test 'This PC is not a test environment' {
        Refuses 'not a Wayfinch test environment' { Assert-LabGuest }
        $output = Join-Path $scratch 'guard'
        $null = New-Item -ItemType Directory $output
        $process = Start-Process powershell.exe -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
            "`"$(Join-Path $PSScriptRoot 'guest\run.ps1')`"", '-Scenario', 'Install', '-Results', "`"$output`""
        Expect ($process.ExitCode -ne 0) 'run.ps1 fails'
        Expect (-not (Get-ChildItem $output)) 'run.ps1 writes nothing'
        Refuses 'only runs as lab-admin' { & (Join-Path $PSScriptRoot 'guest\prepare.ps1') -Tester (New-Object pscredential 'x', (ConvertTo-SecureString 'x' -AsPlainText -Force)) }
    }
    Test 'A standard name alone does not satisfy the guest check' {
        $name = $env:USERNAME
        try { $env:USERNAME = 'lab-tester'; Refuses 'not a Wayfinch test environment' { Assert-LabGuest } } finally { $env:USERNAME = $name }
    }
    Test 'Only a new blank virtual disk can be formatted' {
        $good = @{ BusType = 'File Backed Virtual'; Location = 'E:\lab\disk.vhdx'; PartitionStyle = 'RAW'; IsBoot = $false; IsSystem = $false }
        & $lab { param($disk) Assert-LabDisk ([pscustomobject]$disk) 'E:\lab\disk.vhdx' } $good
        foreach ($change in @{ BusType = 'NVMe' }, @{ Location = 'E:\other.vhdx' }, @{ PartitionStyle = 'GPT' }, @{ IsBoot = $true }, @{ IsSystem = $true }) {
            $bad = $good.Clone(); foreach ($key in $change.Keys) { $bad[$key] = $change[$key] }
            Refuses 'Nothing was formatted' { & $lab { param($disk) Assert-LabDisk ([pscustomobject]$disk) 'E:\lab\disk.vhdx' } $bad }
        }
    }

    # ---- Generated files ----
    Test 'Passwords differ and the answer file stays valid XML' {
        $made = 1..50 | ForEach-Object { & $lab { New-LabPassword } }
        Expect (@($made | Select-Object -Unique).Count -eq 50) 'no repeats'
        Expect (@($made | Where-Object { $_ -cnotmatch '^[A-Za-z0-9_-]{28}$' }).Count -eq 0) 'the expected characters'
        $xml = [xml](& $lab { New-LabAnswerFile 'a<&>"b' 'de-DE' })
        $account = $xml.unattend.settings.component.UserAccounts.LocalAccounts.LocalAccount
        Expect ($account.Password.Value -ceq 'a<&>"b' -and $account.Name -eq 'lab-admin') 'the password survives escaping'
        Expect ($xml.OuterXml -notmatch '\{\{|ProductKey') 'no placeholders or product key'
        Refuses 'Locale' { & $lab { New-LabAnswerFile 'x' '<bad>' } }
    }
    Test 'Edition choice is never a guess' {
        $images = [pscustomobject]@{ ImageName = 'Windows 11 Home' }, [pscustomobject]@{ ImageName = 'Windows 11 Pro' }
        $pick = { param($images, $edition) (Select-LabEdition $images $edition).ImageName }
        Expect ((& $lab $pick $images 'Windows 11 Pro') -eq 'Windows 11 Pro') 'exact match'
        Refuses 'Choose one edition' { & $lab $pick $images '' }
        Refuses 'Choose one edition' { & $lab $pick $images 'Windows 11' }
    }
    Test 'Brave must be signed by Brave' {
        $fake = Join-Path $scratch 'BraveBrowserStandaloneSilentSetup.exe'
        Copy-Item "$env:SystemRoot\System32\whoami.exe" $fake
        Refuses 'not signed by Brave' { & $lab { param($path) Assert-BraveInstaller $path } $fake }
    }

    # Pretend another drive holds Windows, so a marked lab can live in the temporary folder.
    $env:SystemDrive = 'Q:'
    $root = Join-Path $scratch 'lab & more'
    $package = Join-Path $scratch 'package & files'
    $null = New-Item -ItemType Directory $package
    'WayfinchSetup.exe', 'Wayfinch.wfu' | ForEach-Object { [IO.File]::WriteAllText((Join-Path $package $_), $_) }

    Test 'A lab folder is marked, and a folder with other files is left alone' {
        Refuses 'Run Build first' { Assert-LabRoot $root }
        $first = Assert-LabRoot $root -Create
        Expect ((Assert-LabRoot $root) -eq $first) 'the same folder again'
        $other = Join-Path $scratch 'other'
        $null = New-Item -ItemType Directory $other
        [IO.File]::WriteAllText((Join-Path $other 'mine.txt'), 'x')
        Refuses 'not from the lab' { Assert-LabRoot $other -Create }
    }
    Test 'The Sandbox configuration is offline and maps the package read only' {
        $file = New-LabSandbox $root $package
        $config = ([xml][IO.File]::ReadAllText($file)).Configuration
        Expect ($config.Networking -eq 'Disable' -and $config.ClipboardRedirection -eq 'Disable') 'isolation settings'
        $maps = @($config.MappedFolders.MappedFolder)
        Expect ($maps[0].HostFolder -ceq $package -and $maps[0].ReadOnly -eq 'true') 'the package is read only'
        Expect (@($maps | Where-Object { $_.ReadOnly -eq 'false' }).Count -eq 1 -and $maps[2].HostFolder -like '*\results') 'only results are writable'
        $maps | ForEach-Object { Expect (Test-Path -LiteralPath $_.HostFolder) "$($_.HostFolder) exists" }
    }

    # ---- Virtual machines, with recorded fakes ----
    $global:labCalls = New-Object Collections.ArrayList
    $global:labVMs = @()
    $global:labDisks = @()
    $global:labPoints = @()
    function global:Note([string]$Text) { $null = $global:labCalls.Add($Text) }
    function global:Get-VM($Id) { if ($Id) { $global:labVMs | Where-Object { $_.Id -eq $Id } } else { $global:labVMs } }
    function global:Get-VMHardDiskDrive($VM) { $global:labDisks | ForEach-Object { [pscustomobject]@{ Path = $_ } } }
    function global:Get-VMSnapshot($VM) { $global:labPoints }
    function global:Stop-VM($VM, [switch]$TurnOff, [switch]$Force) { Note "stop $TurnOff"; $VM.State = 'Off' }
    function global:Start-VM($VM) { Note 'start'; $VM.State = 'Running' }
    function global:Remove-VM($VM, [switch]$Force) { Note "remove $($VM.Name)"; $global:labVMs = @() }
    function global:Restore-VMSnapshot { [CmdletBinding(SupportsShouldProcess)] param($VMSnapshot) Note "restore $($VMSnapshot.Name)" }
    function global:Checkpoint-VM($VM, $SnapshotName) { Note "checkpoint $SnapshotName $($VM.State)" }
    function global:New-VHD($Path, $ParentPath, [switch]$Differencing) { Note "disk $Differencing"; $global:labDisks = @($Path); [IO.File]::WriteAllText($Path, '') }
    function global:New-VM($Name, $Generation, $MemoryStartupBytes, $VHDPath, $Path, $SwitchName) {
        Note "create network=$SwitchName"
        $global:labVMs = @([pscustomobject]@{ Name = $Name; Id = [guid]::NewGuid(); State = 'Off'; Notes = '' })
        $global:labVMs[0]
    }
    function global:Set-VM($VM, $Notes, $ProcessorCount, [switch]$StaticMemory, $AutomaticCheckpointsEnabled, $CheckpointType, $SnapshotFileLocation,
        $SmartPagingFilePath, $AutomaticStartAction, $AutomaticStopAction) { $VM.Notes = $Notes }
    function global:Set-VMKeyProtector($VM, [switch]$NewLocalKeyProtector) { }
    function global:Enable-VMTPM($VM) { }

    $owner = Get-LabOwner $root
    $folder = Join-Path $root 'vms\clean-1'
    function Reset-Fakes {
        $global:labCalls.Clear()
        $global:labVMs = @([pscustomobject]@{ Name = 'WayfinchLab-clean-1'; Id = [guid]::NewGuid(); State = 'Running'; Notes = $owner })
        $global:labDisks = @(Join-Path $folder 'disk_1.avhdx')
        $global:labPoints = @([pscustomobject]@{ Name = 'Ready' })
        $null = New-Item -ItemType Directory $folder -Force
    }
    Test 'Reset turns the machine off and restores the Ready checkpoint' {
        Reset-Fakes
        Reset-LabEnvironment $root 'clean-1'
        Expect (($global:labCalls -join ', ') -eq 'stop True, restore Ready') "the right calls, not $($global:labCalls -join ', ')"
    }
    Test 'Machines from elsewhere are never changed' {
        foreach ($case in 'notes', 'disk', 'point', 'name') {
            Reset-Fakes
            switch ($case) {
                'notes' { $global:labVMs[0].Notes = 'my machine' }
                'disk' { $global:labDisks += Join-Path $root 'vms\clean-10\disk.vhdx' }
                'point' { $global:labPoints = @() }
                'name' { $global:labVMs[0].Name = 'clean-1' }
            }
            Refuses 'Nothing was changed|found 0' { Reset-LabEnvironment $root 'clean-1' }
            if ($case -in 'notes', 'disk') { Refuses 'Nothing was changed' { Remove-LabVM $root 'clean-1' }; Expect (Test-Path $folder) 'files kept' }
            Expect ($global:labCalls.Count -eq 0) "no changes for $case"
        }
        Refuses 'Names use' { Remove-LabVM $root '..\..\x' }
        Refuses 'Names use' { Remove-LabVM $root '*' }
    }
    Test 'Remove deletes one environment and nothing beside it' {
        Reset-Fakes
        $beside = Join-Path $root 'vms\clean-2'
        $null = New-Item -ItemType Directory $beside -Force
        Remove-LabVM $root 'clean-1'
        Expect (-not (Test-Path $folder) -and (Test-Path $beside)) 'only clean-1 is gone'
        Expect (($global:labCalls -join ', ') -eq 'stop True, remove WayfinchLab-clean-1') 'the right calls'
    }

    # Replace the PowerShell Direct layer. Scenarios write the result a guest would.
    & $lab {
        function script:Invoke-LabGuest($Root, $VM, $Script, $Arguments) {
            if ("$Script" -match 'Test-Path') { return $true }
            if ("$Script" -match '\bRegister-ScheduledTask') { Note "task $($Arguments[1])" }
        }
        function script:Wait-LabDesktop { }
        function script:Copy-LabGuest($Root, $VM, $From, $To, [switch]$FromGuest) {
            if ($FromGuest) { [IO.File]::WriteAllText((Join-Path $To 'result.json'), $global:labResult) } else { Note "send $(Split-Path $From -Leaf)" }
        }
    }
    $null = New-Item -ItemType Directory (Join-Path $root 'image')
    [IO.File]::WriteAllText((Join-Path $root 'image\image.json'), '{"edition":"test"}')

    Test 'A new environment is offline and its checkpoint is taken while off' {
        Reset-Fakes; $global:labVMs = @(); Remove-Item $folder -Recurse
        New-LabEnvironment $root 'clean-1' '' '' '' '' 8
        Expect (($global:labCalls -join ', ') -eq 'disk True, create network=, start, stop False, checkpoint Ready Off') "the right calls, not $($global:labCalls -join ', ')"
        Expect ((Get-Content (Join-Path $folder 'environment.json') -Raw | ConvertFrom-Json).kind -eq 'clean') 'recorded as clean'
        Refuses 'already exists' { New-LabEnvironment $root 'clean-1' '' '' '' '' 8 }
    }
    Test 'A coexistence environment reports what is missing and refuses a beta without an identity' {
        Remove-LabVM $root 'clean-1'
        Refuses 'beta cannot be added yet' { New-LabEnvironment $root 'mixed' $package $package '' '' 8 }
        $global:labResult = '{"passed":true,"error":null,"checks":[]}'
        New-LabEnvironment $root 'mixed' $package '' '' '' 8 -WarningAction SilentlyContinue
        $record = Get-Content (Join-Path $root 'vms\mixed\environment.json') -Raw | ConvertFrom-Json
        Expect ($record.kind -eq 'coexistence' -and ($record.missing -join ',') -eq 'beta,brave') 'beta and Brave listed as missing'
    }
    Test 'Run sends one package, keeps the results and fails when a check fails' {
        $global:labCalls.Clear()
        $global:labResult = '{"passed":true,"error":null,"checks":[]}'
        $null = Invoke-LabScenario $root 'mixed' 'Update' $package
        Expect (($global:labCalls -join ', ') -eq 'start, send guest, send products.json, send WayfinchSetup.exe, send Wayfinch.wfu, task Update') "the right calls, not $($global:labCalls -join ', ')"
        $global:labResult = '{"passed":false,"error":null,"checks":[{"name":"Shortcuts removed","passed":false}]}'
        Refuses 'Shortcuts removed' { Invoke-LabScenario $root 'mixed' 'Uninstall' '' }
        Expect (@(Get-ChildItem (Join-Path $root 'results\mixed') -Recurse -Filter result.json).Count -eq 3) 'every run kept its result'
    }
    $env:SystemDrive = $realDrive

    # ---- Records ----
    Test 'Preview names match the ones Setup uses' {
        $contracts = [IO.File]::ReadAllText((Join-Path $repository 'windows\setup\Contracts.cs'))
        $shell = [IO.File]::ReadAllText((Join-Path $repository 'windows\setup\WindowsShell.cs'))
        $preview = $products.preview
        Expect ($contracts.Contains("Product = `"$($preview.uninstallKey)`"")) 'the product ID'
        Expect ($contracts.Contains("DisplayName = `"$($preview.registeredName)`"")) 'the display name'
        Expect ($preview.installFolder -eq "Programs\$($preview.registeredName)") 'the install folder'
        Expect ($shell.Contains("ProgId = `"$($preview.progId)`"")) 'the ProgID'
    }
    $before = $null
    & $guest {
        $script:fakeKeys = @{}
        $script:fakeClasses = @()
        function script:Read-LabKey([string]$Path) { $script:fakeKeys[$Path] }
        function script:Get-LabClassNames { $script:fakeClasses }
        function script:Get-LabAccount { [ordered]@{ administrator = $false; elevated = $false } }
    }
    function Take { Get-LabSnapshot $products (Join-Path $scratch 'local') @(Join-Path $scratch 'menu') }
    function Failures($Before, $After, $Scenario, $Kind = 'clean') { @(Compare-LabSnapshot $Before $After $Scenario $Kind '9.9' | Where-Object { -not $_.passed } | ForEach-Object { $_.name }) -join ', ' }
    Test 'Snapshots tell a clean install from a broken one' {
        $null = New-Item -ItemType Directory (Join-Path $scratch 'local'), (Join-Path $scratch 'menu')
        $before = Take
        $app = Join-Path $scratch 'local\Programs\Wayfinch Development\Current\browser'
        $null = New-Item -ItemType Directory $app, (Join-Path $scratch 'local\Wayfinch\Development\User Data') -Force
        'wayfinch.exe' | ForEach-Object { [IO.File]::WriteAllText((Join-Path $app $_), 'x') }
        'Wayfinch Development', 'Manage Wayfinch Development' | ForEach-Object { [IO.File]::WriteAllText((Join-Path $scratch "menu\$_.lnk"), 'x') }
        & $guest {
            $script:fakeKeys['HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Wayfinch.Development'] = @{ DisplayVersion = '9.9' }
            $script:fakeKeys['HKCU:\Software\RegisteredApplications'] = @{ 'Wayfinch Development' = 'x' }
            $script:fakeClasses = @('WayfinchDevelopmentHTML')
        }
        $after = Take
        $found = Failures $before $after 'Install'
        Expect ($found -eq '') "a good install passes, not: $found"
        Expect ((Failures $after $after 'Uninstall') -eq 'Program folder removed, Windows entries removed, Shortcuts removed') 'a failed uninstall is noticed'
        Expect ((Failures $after $before 'Uninstall') -eq 'Profile folder kept') 'a deleted profile is noticed'

        & $guest { $script:fakeKeys['HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice'] = @{ ProgId = 'WayfinchDevelopmentHTML' } }
        Expect ((Failures $before (Take) 'Install') -eq 'Default app choices unchanged') 'a changed default is noticed'
        & $guest { $script:fakeKeys.Remove('HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice'); $script:fakeClasses += 'BraveHTML.ABC' }
        Expect ((Failures $before (Take) 'Install') -eq 'Left alone: brave') 'a change to Brave is noticed'
        & $guest { $script:fakeClasses = @('WayfinchDevelopmentHTML'); function script:Get-LabAccount { [ordered]@{ administrator = $true; elevated = $true } } }
        Expect ((Failures $before (Take) 'Install') -eq 'Standard account, not elevated') 'an administrator is noticed'
        Expect ((Failures $before (Take) 'Install' 'sandbox') -eq '') 'Sandbox makes no standard account claim'
    }

    if (-not $SkipSetupWindow) {
        $exe = Join-Path $scratch 'LabSetupHost.exe'
        Test 'The Setup window driver compiles against the current Setup source' {
            $key = Join-Path $scratch 'ReleaseKey.cs'
            [IO.File]::WriteAllText($key, 'namespace Wayfinch.Setup { internal static class ReleaseKey { internal const string Modulus = "AA=="; internal const string Exponent = "AQAB"; } }')
            $code = 'import sys; sys.path.insert(0, sys.argv[1]); from distribute import compile_setup; compile_setup(sys.argv[2], sys.argv[3], extra=[sys.argv[4]], main=''Wayfinch.Setup.SetupHost'', target=''exe'')'
            python -B -c $code (Join-Path $repository 'windows') $exe $key (Join-Path $PSScriptRoot 'tests\SetupHost.cs')
            Expect ($LASTEXITCODE -eq 0) 'compiled'
        }
        foreach ($scenario in 'Install', 'Update', 'Uninstall', 'Fail') {
            Test "Driving the Setup window: $scenario" {
                $log = Join-Path $scratch "$scenario.log"
                & $exe $scenario (Join-Path $PSScriptRoot 'tests\drive-setup.ps1') $log
                $code = $LASTEXITCODE
                $text = if (Test-Path $log) { [IO.File]::ReadAllText($log) } else { 'no log' }
                Expect ($code -eq 0) "exit code 0, not $code ($text)"
                if ($scenario -eq 'Fail') { Expect ($text -match 'Setup stopped.*Synthetic failure') "the window's own message in: $text" }
                else { Expect ($text -eq 'done') "a finished run, not: $text" }
            }
        }
    }
} finally {
    $env:SystemDrive = $realDrive
    Remove-Module lab, guest -ErrorAction SilentlyContinue
    if ($scratch -like '*wayfinch-lab-test-*') { Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue }
}
"`n$script:passed passed, $script:failed failed"
if ($script:failed) { exit 1 }

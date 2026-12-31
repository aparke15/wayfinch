# SPDX-License-Identifier: MPL-2.0
# Host side of the Windows test lab. lab.ps1 is the command line for it.
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'

$Marker = '.wayfinch-lab.json'
$Ready = 'Ready'
$Prefix = 'WayfinchLab-'
$GuestRoot = 'C:\WayfinchLab'
$MinimumFree = 60GB

# ---- Folder. Everything the lab writes stays in one marked folder off the system drive. ----

function Assert-LabRoot([string]$Path, [switch]$Create) {
    if (-not [IO.Path]::IsPathRooted($Path) -or $Path -notmatch '^[A-Za-z]:[\\/]') { throw 'Give -Root as a full local path, such as E:\WayfinchLab.' }
    $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    if ($full.Length -le 2) { throw 'Choose a folder, not a whole drive.' }
    $drive = $full.Substring(0, 2)
    if ($drive -eq $env:SystemDrive) { throw "Keep lab files off $env:SystemDrive." }
    $volume = [IO.DriveInfo]::new($drive)
    if ($volume.DriveType -ne 'Fixed' -or $volume.DriveFormat -ne 'NTFS') { throw "$drive must be a fixed NTFS drive." }
    for ($folder = $full; $folder.Length -gt 3; $folder = Split-Path $folder -Parent) {
        if (Test-Path -LiteralPath (Join-Path $folder '.git')) { throw 'Keep lab files outside a Git checkout.' }
        $item = Get-Item -LiteralPath $folder -Force -ErrorAction SilentlyContinue
        if ($item -and $item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'The lab folder cannot go through a link.' }
    }
    $file = Join-Path $full $Marker
    if (-not (Test-Path -LiteralPath $file)) {
        if (-not $Create) { throw "No lab at $full. Run Build first." }
        if ((Test-Path -LiteralPath $full) -and (Get-ChildItem -LiteralPath $full -Force)) { throw "$full already has files that are not from the lab." }
        $null = New-Item -ItemType Directory -Path $full -Force
        Write-LabJson $file @{ id = [guid]::NewGuid().ToString() }
    }
    return $full
}

function Write-LabJson([string]$Path, $Value) { [IO.File]::WriteAllText($Path, (ConvertTo-Json $Value -Depth 8)) }
function Read-LabJson([string]$Path) { Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json }
function Get-LabOwner([string]$Root) { "Wayfinch test lab $((Read-LabJson (Join-Path $Root $Marker)).id)" }

function Assert-LabName([string]$Name) {
    if ($Name -cnotmatch '^[a-z0-9][a-z0-9-]{0,30}$') { throw 'Names use lowercase letters, digits and hyphens, up to 31 characters.' }
}

function Assert-LabPackage([string]$Path) {
    foreach ($file in 'WayfinchSetup.exe', 'Wayfinch.wfu') {
        if (-not (Test-Path -LiteralPath (Join-Path $Path $file) -PathType Leaf)) { throw "The package folder has no $file." }
    }
    return (Resolve-Path -LiteralPath $Path).ProviderPath
}

function Assert-BraveInstaller([string]$Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|, )O="?Brave Software, Inc\."?(,|$)') {
        throw 'The Brave installer is not signed by Brave Software, Inc.'
    }
    if ((Split-Path $Path -Leaf) -notlike 'Brave*.exe') { throw 'The Brave installer should keep its original name.' }
    return (Resolve-Path -LiteralPath $Path).ProviderPath
}

# ---- What this PC offers. Read only, works without elevation. ----

function Test-LabElevated {
    ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-LabHost {
    $windows = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $features = @{}
    Get-CimInstance Win32_OptionalFeature -Filter "Name='Microsoft-Hyper-V-All' OR Name='Containers-DisposableClientVM'" |
        ForEach-Object { $features[$_.Name] = $_.InstallState -eq 1 }
    $computer = Get-CimInstance Win32_ComputerSystem
    $drives = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and $_.DriveType -eq 'Fixed' } | ForEach-Object {
        [ordered]@{ drive = $_.Name.Substring(0, 2); format = $_.DriveFormat; freeGB = [int]($_.AvailableFreeSpace / 1GB)
            suitable = $_.Name.Substring(0, 2) -ne $env:SystemDrive -and $_.DriveFormat -eq 'NTFS' -and $_.AvailableFreeSpace -ge $MinimumFree }
    })
    return [ordered]@{
        edition = $windows.EditionID
        windows = "$($windows.DisplayVersion) $($windows.CurrentBuild).$($windows.UBR)"
        memoryGB = [int]($computer.TotalPhysicalMemory / 1GB)
        elevated = Test-LabElevated
        hyperV = [bool]$features['Microsoft-Hyper-V-All']
        sandbox = [bool]$features['Containers-DisposableClientVM']
        drives = $drives
    }
}

function Assert-LabHyperV([switch]$Elevated) {
    if (-not (Get-Command Get-VM -ErrorAction SilentlyContinue)) { throw 'Hyper-V is not enabled on this PC. See docs/windows-lab.md.' }
    if ($Elevated -and -not (Test-LabElevated)) { throw 'Build creates and formats a virtual disk. Run it from an elevated PowerShell window.' }
}

# ---- Virtual machines. The lab only touches machines it created. ----

function Get-LabVM([string]$Root, [string]$Name, [switch]$Optional) {
    Assert-LabName $Name
    $found = @(Get-VM | Where-Object { $_.Name -eq "$Prefix$Name" })
    if ($found.Count -eq 0 -and $Optional) { return $null }
    if ($found.Count -ne 1) { throw "Expected one environment named $Name, found $($found.Count)." }
    $vm = $found[0]
    $folder = (Join-Path $Root "vms\$Name") + '\'
    if ($vm.Notes -cne (Get-LabOwner $Root)) { throw "$($vm.Name) was not created by this lab. Nothing was changed." }
    foreach ($disk in Get-VMHardDiskDrive -VM $vm) {
        if (-not [IO.Path]::GetFullPath($disk.Path).StartsWith($folder, [StringComparison]::OrdinalIgnoreCase)) {
            throw "$($vm.Name) uses a disk outside its lab folder. Nothing was changed."
        }
    }
    return $vm
}

function New-LabVM([string]$Root, [string]$Name, [string]$Disk, [string]$Switch, [int]$MemoryGB) {
    $folder = Join-Path $Root "vms\$Name"
    $options = @{ Name = "$Prefix$Name"; Generation = 2; MemoryStartupBytes = $MemoryGB * 1GB; VHDPath = $Disk; Path = $folder }
    if ($Switch) { $options.SwitchName = $Switch }
    $vm = New-VM @options
    Set-VM -VM $vm -Notes (Get-LabOwner $Root) -ProcessorCount 4 -StaticMemory -AutomaticCheckpointsEnabled $false `
        -CheckpointType Standard -SnapshotFileLocation $folder -SmartPagingFilePath $folder -AutomaticStartAction Nothing -AutomaticStopAction ShutDown
    # Windows 11 expects a TPM. A new one belongs to this VM only.
    Set-VMKeyProtector -VM $vm -NewLocalKeyProtector
    Enable-VMTPM -VM $vm
    return $vm
}

function Stop-LabVM($VM, [switch]$Discard) {
    if ((Get-VM -Id $VM.Id).State -eq 'Off') { return }
    if ($Discard) { Stop-VM -VM $VM -TurnOff -Force } else { Stop-VM -VM $VM -Force }
}

function Remove-LabVM([string]$Root, [string]$Name) {
    $vm = Get-LabVM $Root $Name -Optional
    if ($vm) {
        Stop-LabVM $vm -Discard
        Remove-VM -VM $vm -Force
    }
    $folder = Join-Path $Root "vms\$Name"
    # Hyper-V may still be merging the removed checkpoint into its disk.
    for ($try = 1; Test-Path -LiteralPath $folder; $try++) {
        try { Remove-Item -LiteralPath $folder -Recurse -Force } catch { if ($try -ge 24) { throw } else { Start-Sleep -Seconds 5 } }
    }
}

function Get-LabCredential([string]$Root, [string]$Account) { (Import-Clixml -LiteralPath (Join-Path $Root 'image\accounts.xml'))[$Account] }

# PowerShell Direct works without a network, so the VM can stay disconnected.
function Invoke-LabGuest([string]$Root, $VM, [scriptblock]$Script, [object[]]$Arguments = @()) {
    Invoke-Command -VMId $VM.Id -Credential (Get-LabCredential $Root 'admin') -ScriptBlock $Script -ArgumentList $Arguments -ErrorAction Stop
}

function Copy-LabGuest([string]$Root, $VM, [string]$From, [string]$To, [switch]$FromGuest) {
    $session = New-PSSession -VMId $VM.Id -Credential (Get-LabCredential $Root 'admin')
    try {
        if ($FromGuest) { Copy-Item -FromSession $session -Path $From -Destination $To -Recurse -Force }
        else { Copy-Item -ToSession $session -LiteralPath $From -Destination $To -Recurse -Force }
    } finally { Remove-PSSession $session }
}

function Wait-LabGuest([string]$Root, $VM, [scriptblock]$Script, [string]$What, [int]$Minutes) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $last = 'no answer yet'
    while ($clock.Elapsed.TotalMinutes -lt $Minutes) {
        try { if (Invoke-LabGuest $Root $VM $Script) { return } else { $last = 'not ready' } } catch { $last = $_.Exception.Message }
        Start-Sleep -Seconds 5
    }
    throw "Timed out after $Minutes minutes waiting for $What. Last answer: $last"
}

function Wait-LabDesktop([string]$Root, $VM) {
    Wait-LabGuest $Root $VM {
        @(Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" |
            Where-Object { (Invoke-CimMethod -InputObject $_ -MethodName GetOwner).User -eq 'lab-tester' }).Count -gt 0
    } 'the tester''s desktop' 15
}

# ---- Base image ----

function New-LabPassword {
    # 24 characters from an unbiased 64-symbol set, then one of each kind for password rules.
    $symbols = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    $bytes = New-Object byte[] 24
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $random.GetBytes($bytes) } finally { $random.Dispose() }
    return (-join ($bytes | ForEach-Object { $symbols[$_ -band 63] })) + 'aA1-'
}

function New-LabCredential([string]$Name) {
    New-Object pscredential $Name, (ConvertTo-SecureString (New-LabPassword) -AsPlainText -Force)
}

function New-LabAnswerFile([string]$Password, [string]$Locale) {
    if ($Locale -notmatch '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})+$') { throw 'Give -Locale as a name such as en-US.' }
    $text = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'unattend.xml'))
    return $text.Replace('{{PASSWORD}}', [Security.SecurityElement]::Escape($Password)).Replace('{{LOCALE}}', $Locale)
}

function Select-LabEdition($Images, [string]$Edition) {
    $found = @($Images | Where-Object { -not $Edition -or $_.ImageName -eq $Edition })
    if ($found.Count -ne 1) { throw "Choose one edition with -Edition. This ISO has: $(($Images | ForEach-Object { $_.ImageName }) -join ', ')" }
    return $found[0]
}

# The last check before formatting. A real disk can never pass it.
function Assert-LabDisk($Disk, [string]$File) {
    if ($Disk.BusType -ne 'File Backed Virtual' -or $Disk.Location -ne $File -or $Disk.PartitionStyle -ne 'RAW' -or $Disk.IsBoot -or $Disk.IsSystem) {
        throw 'The new virtual disk could not be identified with certainty. Nothing was formatted.'
    }
}

function Write-LabDisk([string]$Iso, [string]$Edition, [string]$File, [string]$AnswerFile) {
    $media = $mounted = $null
    try {
        $media = Mount-DiskImage -ImagePath $Iso -Access ReadOnly -PassThru
        $source = "$(($media | Get-Volume).DriveLetter):\sources\install"
        $source = "$source.wim", "$source.esd" | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        if (-not $source) { throw 'The ISO has no Windows installation image.' }
        $image = Select-LabEdition @(Get-WindowsImage -ImagePath $source) $Edition
        $details = Get-WindowsImage -ImagePath $source -Index $image.ImageIndex
        # Architecture 9 is x64. Client editions of Windows 11 start at build 22000.
        if ([int]$details.Architecture -ne 9 -or ([version]$details.Version).Build -lt 22000 -or $details.InstallationType -ne 'Client') {
            throw "Expected Windows 11 x64, found $($image.ImageName) $($details.Version)."
        }

        $null = New-VHD -Path $File -SizeBytes 80GB -Dynamic
        $mounted = Mount-VHD -Path $File -Passthru
        $disk = Get-Disk -Number $mounted.DiskNumber
        Assert-LabDisk $disk $File
        $null = Initialize-Disk -InputObject $disk -PartitionStyle GPT
        # Format it as a normal partition first. Windows refuses to format an EFI one.
        $boot = New-Partition -InputObject $disk -Size 260MB -AssignDriveLetter
        $null = Format-Volume -Partition $boot -FileSystem FAT32 -NewFileSystemLabel 'System' -Confirm:$false
        $main = New-Partition -InputObject $disk -UseMaximumSize -AssignDriveLetter
        $null = Format-Volume -Partition $main -FileSystem NTFS -NewFileSystemLabel 'Windows' -Confirm:$false
        $windows = "$($main.DriveLetter):\"

        $null = Expand-WindowsImage -ImagePath $source -Index $image.ImageIndex -ApplyPath $windows
        & "$env:SystemRoot\System32\bcdboot.exe" "${windows}Windows" /s "$($boot.DriveLetter):" /f UEFI | Out-Null
        if ($LASTEXITCODE) { throw "bcdboot returned $LASTEXITCODE" }
        Set-Partition -InputObject $boot -GptType '{c12a7328-f81f-11d2-ba4b-00a0c93ec93b}'
        $null = New-Item -ItemType Directory -Path "${windows}Windows\Panther" -Force
        [IO.File]::WriteAllText("${windows}Windows\Panther\unattend.xml", $AnswerFile)
        return [ordered]@{ edition = $image.ImageName; version = $details.Version }
    } finally {
        if ($mounted) { Dismount-VHD -Path $File }
        if ($media) { $null = Dismount-DiskImage -ImagePath $Iso }
    }
}

function New-LabImage([string]$Root, [string]$Iso, [string]$Edition, [string]$Locale, [string]$Switch, [int]$MemoryGB) {
    Assert-LabHyperV -Elevated
    $Iso = (Resolve-Path -LiteralPath $Iso).ProviderPath
    $Root = Assert-LabRoot $Root -Create
    if ([IO.DriveInfo]::new($Root.Substring(0, 2)).AvailableFreeSpace -lt $MinimumFree) { throw 'Building needs 60 GB free on the lab drive.' }
    $folder = Join-Path $Root 'image'
    $base = Join-Path $folder 'base.vhdx'
    if (Test-Path -LiteralPath $base) { throw 'This lab already has a base image. Use a new -Root to build another.' }
    $answers = New-LabAnswerFile 'check' $Locale # Reject a bad locale before the slow part.
    Remove-LabVM $Root 'image-build' # Only ever a build that stopped halfway.
    $null = New-Item -ItemType Directory -Path $folder, (Join-Path $Root 'vms\image-build') -Force

    $accounts = @{ admin = New-LabCredential 'lab-admin'; tester = New-LabCredential 'lab-tester' }
    # Windows encrypts this file for the account that builds the lab.
    $accounts | Export-Clixml -LiteralPath (Join-Path $folder 'accounts.xml') -Force
    $answers = New-LabAnswerFile $accounts.admin.GetNetworkCredential().Password $Locale
    $disk = Join-Path $Root 'vms\image-build\disk.vhdx'
    Write-Host 'Applying Windows to a new virtual disk'
    $applied = Write-LabDisk $Iso $Edition $disk $answers

    Write-Host 'Starting it for the first time'
    $vm = New-LabVM $Root 'image-build' $disk $Switch $MemoryGB
    Start-VM -VM $vm
    Wait-LabGuest $Root $vm {
        $setup = Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\Setup'
        $setup.SystemSetupInProgress -eq 0 -and $setup.OOBEInProgress -eq 0
    } 'Windows to finish its first start' 45
    Invoke-LabGuest $Root $vm ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'guest\prepare.ps1')))) @($accounts.tester)
    Stop-LabVM $vm
    Start-VM -VM $vm
    Wait-LabDesktop $Root $vm
    $license = Get-LabLicense $Root $vm
    Stop-LabVM $vm
    Remove-VM -VM $vm -Force
    Move-Item -LiteralPath $disk -Destination $base
    Set-ItemProperty -LiteralPath $base -Name IsReadOnly -Value $true
    Write-LabJson (Join-Path $folder 'image.json') ([ordered]@{
        edition = $applied.edition; version = $applied.version; locale = $Locale
        built = [DateTime]::UtcNow.ToString('o'); isoSha256 = (Get-FileHash -LiteralPath $Iso).Hash.ToLowerInvariant(); license = $license
    })
    Remove-LabVM $Root 'image-build'
}

function Get-LabLicense([string]$Root, $VM) {
    Invoke-LabGuest $Root $VM {
        $product = Get-CimInstance SoftwareLicensingProduct -Filter "ApplicationID='55c92734-d682-4d71-983e-d6ec3f16059f' AND PartialProductKey IS NOT NULL" |
            Select-Object -First 1
        if ($product) { "status $($product.LicenseStatus), $($product.GracePeriodRemaining) minutes left" } else { 'no license found' }
    }
}

# ---- Environments ----

function New-LabEnvironment([string]$Root, [string]$Name, [string]$Preview, [string]$Beta, [string]$Brave, [string]$Switch, [int]$MemoryGB) {
    Assert-LabHyperV
    $Root = Assert-LabRoot $Root
    Assert-LabName $Name
    if ($Name -eq 'image-build') { throw 'That name is reserved.' }
    $image = Join-Path $Root 'image\image.json'
    if (-not (Test-Path -LiteralPath $image)) { throw 'The base image is not finished. Run Build again.' }
    if (Get-LabVM $Root $Name -Optional) { throw "$Name already exists. Use Reset, or Remove it first." }
    $folder = Join-Path $Root "vms\$Name"
    if (Test-Path -LiteralPath $folder) { throw "Files from an earlier $Name remain. Use Remove first." }

    $kind = if ($Preview -or $Beta -or $Brave) { 'coexistence' } else { 'clean' }
    if ($Beta) {
        $identity = (Read-LabJson (Join-Path $PSScriptRoot 'products.json')).beta
        if ($identity.PSObject.Properties['pending']) { throw "The beta cannot be added yet. $($identity.pending)." }
        throw 'Teach run.ps1 to install the beta now that products.json describes it.'
    }
    if ($Preview) { $Preview = Assert-LabPackage $Preview }
    if ($Brave) { $Brave = Assert-BraveInstaller $Brave }

    try {
        $null = New-Item -ItemType Directory -Path $folder
        $disk = Join-Path $folder 'disk.vhdx'
        $null = New-VHD -Path $disk -ParentPath (Join-Path $Root 'image\base.vhdx') -Differencing
        $vm = New-LabVM $Root $Name $disk $Switch $MemoryGB
        Start-VM -VM $vm
        Wait-LabDesktop $Root $vm
        Invoke-LabGuest $Root $vm { param($kind) Set-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\WayfinchLab' -Name Kind -Value $kind } @($kind)
        $installed = @()
        if ($Preview) { $null = Invoke-LabScenario $Root $Name 'Install' $Preview; $installed += 'preview' }
        if ($Brave) { $null = Invoke-LabScenario $Root $Name 'Brave' $Brave; $installed += 'brave' }
        Clear-LabGuest $Root $vm
        Stop-LabVM $vm
        Checkpoint-VM -VM $vm -SnapshotName $Ready
    } catch {
        Write-Warning "$Name was not finished. Look at it in Hyper-V Manager, then use Remove."
        throw
    }
    $missing = @('preview', 'beta', 'brave' | Where-Object { $kind -eq 'coexistence' -and $_ -notin $installed })
    Write-LabJson (Join-Path $folder 'environment.json') ([ordered]@{
        name = $Name; kind = $kind; installed = $installed; missing = $missing; network = [bool]$Switch
        created = [DateTime]::UtcNow.ToString('o'); image = Read-LabJson $image
    })
    if ($missing) { Write-Warning "This coexistence environment is incomplete. Missing: $($missing -join ', ')" }
}

function Reset-LabEnvironment([string]$Root, [string]$Name) {
    Assert-LabHyperV
    $Root = Assert-LabRoot $Root
    $vm = Get-LabVM $Root $Name
    $points = @(Get-VMSnapshot -VM $vm | Where-Object { $_.Name -eq $Ready })
    if ($points.Count -ne 1) { throw "Expected one '$Ready' checkpoint, found $($points.Count). Nothing was changed." }
    Stop-LabVM $vm -Discard
    Restore-VMSnapshot -VMSnapshot $points[0] -Confirm:$false
}

function Clear-LabGuest([string]$Root, $VM) {
    $null = Invoke-LabGuest $Root $VM {
        param($root)
        foreach ($name in 'package', 'guest') {
            if (Test-Path -LiteralPath "$root\$name") { Remove-Item -LiteralPath "$root\$name" -Recurse -Force }
        }
        Get-ChildItem -LiteralPath "$root\results" -Force | Remove-Item -Recurse -Force
    } @($GuestRoot)
}

# $Package is a build folder, one Brave installer, or empty.
function Invoke-LabScenario([string]$Root, [string]$Name, [string]$Scenario, [string]$Package) {
    Assert-LabHyperV
    $Root = Assert-LabRoot $Root
    $vm = Get-LabVM $Root $Name
    if ($Scenario -in 'Install', 'Update') { $Package = Assert-LabPackage $Package }
    if ($vm.State -ne 'Running') { Start-VM -VM $vm }
    Wait-LabDesktop $Root $vm
    Clear-LabGuest $Root $vm
    Copy-LabGuest $Root $vm (Join-Path $PSScriptRoot 'guest') $GuestRoot
    Copy-LabGuest $Root $vm (Join-Path $PSScriptRoot 'products.json') $GuestRoot
    $null = Invoke-LabGuest $Root $vm { param($root) $null = New-Item -ItemType Directory -Path "$root\package" } @($GuestRoot)
    $files = if ($Scenario -in 'Install', 'Update') { 'WayfinchSetup.exe', 'Wayfinch.wfu' | ForEach-Object { Join-Path $Package $_ } } elseif ($Scenario -eq 'Brave') { $Package }
    foreach ($file in $files) { Copy-LabGuest $Root $vm $file "$GuestRoot\package" }

    # A task with an interactive token runs on the tester's own desktop with the tester's own rights.
    Invoke-LabGuest $Root $vm {
        param($root, $scenario)
        $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Minimized -ExecutionPolicy Bypass -File $root\guest\run.ps1 -Scenario $scenario"
        $who = New-ScheduledTaskPrincipal -UserId 'lab-tester' -LogonType Interactive -RunLevel Limited
        $null = Register-ScheduledTask -TaskName 'WayfinchLab' -Action $action -Principal $who -Force
        Start-ScheduledTask -TaskName 'WayfinchLab'
    } @($GuestRoot, $Scenario)
    try { Wait-LabGuest $Root $vm ([scriptblock]::Create("Test-Path -LiteralPath '$GuestRoot\results\result.json'")) "the $Scenario scenario" 25 }
    finally {
        Invoke-LabGuest $Root $vm { Unregister-ScheduledTask -TaskName 'WayfinchLab' -Confirm:$false }
        $folder = Save-LabResults $Root $Name $vm $Scenario
        Write-Host "Results: $folder"
    }
    $result = Read-LabJson (Join-Path $folder 'result.json')
    if (-not $result.passed) {
        $failed = @($result.checks | Where-Object { -not $_.passed } | ForEach-Object { $_.name })
        throw "$Scenario did not pass on ${Name}: $(@(@($result.error) + $failed | Where-Object { $_ }) -join '; ')"
    }
    return $result
}

function Save-LabResults([string]$Root, [string]$Name, $VM, [string]$Scenario) {
    $folder = Join-Path $Root "results\$Name\$([DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss'))-$($Scenario.ToLowerInvariant())"
    $null = New-Item -ItemType Directory -Path $folder
    Copy-LabGuest $Root $VM "$GuestRoot\results\*" $folder -FromGuest
    $crashes = Invoke-LabGuest $Root $VM {
        # Application Error, Application Hang, Windows Error Reporting and .NET Runtime, since this start.
        $since = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
        Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000, 1001, 1002, 1026; StartTime = $since } -ErrorAction SilentlyContinue |
            ForEach-Object { [pscustomobject]@{ time = $_.TimeCreated.ToUniversalTime().ToString('o'); source = $_.ProviderName; message = $_.Message } }
    }
    Write-LabJson (Join-Path $folder 'environment.json') ([ordered]@{
        name = $Name; scenario = $Scenario; image = Read-LabJson (Join-Path $Root 'image\image.json')
        license = Get-LabLicense $Root $VM; crashes = @($crashes | Where-Object { $_ } | Select-Object time, source, message)
    })
    return $folder
}

# ---- Windows Sandbox. A quick Setup check only, because its account is an administrator. ----

function New-LabSandbox([string]$Root, [string]$Package) {
    $Root = Assert-LabRoot $Root -Create
    $Package = Assert-LabPackage $Package
    $folder = Join-Path $Root "sandbox\$([DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss'))"
    $null = New-Item -ItemType Directory -Path "$folder\results", "$folder\lab" -Force
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'guest') -Destination "$folder\lab" -Recurse
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'products.json') -Destination "$folder\lab"
    $escape = { param($text) [Security.SecurityElement]::Escape($text) }
    $xml = @"
<Configuration>
  <Networking>Disable</Networking>
  <VGpu>Disable</VGpu>
  <ClipboardRedirection>Disable</ClipboardRedirection>
  <PrinterRedirection>Disable</PrinterRedirection>
  <AudioInput>Disable</AudioInput>
  <VideoInput>Disable</VideoInput>
  <MappedFolders>
    <MappedFolder><HostFolder>$(& $escape $Package)</HostFolder><SandboxFolder>C:\WayfinchPackage</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>$(& $escape "$folder\lab")</HostFolder><SandboxFolder>C:\WayfinchLab</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>$(& $escape "$folder\results")</HostFolder><SandboxFolder>C:\WayfinchResults</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>
  </MappedFolders>
  <LogonCommand><Command>powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\WayfinchLab\guest\run.ps1 -Scenario Install -Package C:\WayfinchPackage -Results C:\WayfinchResults</Command></LogonCommand>
</Configuration>
"@
    $file = Join-Path $folder 'wayfinch.wsb'
    [IO.File]::WriteAllText($file, $xml)
    return $file
}

Export-ModuleMember -Function Assert-LabRoot, Get-LabHost, Get-LabVM, Get-LabOwner, Assert-LabHyperV, New-LabImage, New-LabEnvironment,
    Reset-LabEnvironment, Remove-LabVM, Invoke-LabScenario, New-LabSandbox

# SPDX-License-Identifier: MPL-2.0
# Runs once as lab-admin inside a new test VM. lab.ps1 sends it over PowerShell Direct.
param(
    [Parameter(Mandatory)][pscredential]$Tester
)
$ErrorActionPreference = 'Stop'
if ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or $env:USERNAME -ne 'lab-admin') {
    throw 'This only runs as lab-admin inside a Wayfinch test VM.'
}

function Set-Value([string]$Key, [string]$Name, $Value, [string]$Type = 'String') {
    if (-not (Test-Path -LiteralPath $Key)) { $null = New-Item -Path $Key -Force }
    $null = New-ItemProperty -LiteralPath $Key -Name $Name -Value $Value -PropertyType $Type -Force
}

# A member of Users and nothing else. The tests must see what an ordinary person sees.
$name = $Tester.UserName
$null = New-LocalUser -Name $name -Password $Tester.Password -PasswordNeverExpires -UserMayNotChangePassword
Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $name
Set-LocalUser -Name 'lab-admin' -PasswordNeverExpires $true

# The tester's desktop has to be open for Setup and the browser to be tested.
# Winlogon keeps this password readable inside the VM. It opens nothing else.
$logon = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
Set-Value $logon 'AutoAdminLogon' '1'
Set-Value $logon 'DefaultUserName' $name
Set-Value $logon 'DefaultDomainName' $env:COMPUTERNAME
Set-Value $logon 'DefaultPassword' $Tester.GetNetworkCredential().Password
Set-Value 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\OOBE' 'DisablePrivacyExperience' 1 DWord
Set-Value 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' 'EnableFirstLogonAnimation' 0 DWord
foreach ($setting in 'monitor-timeout-ac', 'standby-timeout-ac', 'hibernate-timeout-ac') {
    powercfg.exe /change $setting 0
    if ($LASTEXITCODE) { throw "powercfg could not set $setting" }
}

# The tester can read what it is given and write only its results.
$lab = 'C:\WayfinchLab'
$null = New-Item -ItemType Directory -Path "$lab\results" -Force
icacls.exe $lab /inheritance:r /grant '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
if ($LASTEXITCODE) { throw 'Could not protect the lab folder' }
icacls.exe "$lab\results" /grant '*S-1-5-32-545:(OI)(CI)M' | Out-Null
if ($LASTEXITCODE) { throw 'Could not open the results folder to the tester' }

# The answer file holds the administrator's password.
foreach ($folder in "$env:SystemRoot\Panther", "$env:SystemRoot\System32\Sysprep") {
    Get-ChildItem -LiteralPath $folder -Filter 'unattend*.xml' -Recurse -Force -ErrorAction SilentlyContinue | Remove-Item -Force
}
if (Test-Path -LiteralPath "$env:SystemRoot\Panther\unattend.xml") { throw 'The answer file is still in the image' }

# Every guest script refuses to run without this. Standard accounts cannot create it.
Set-Value 'HKLM:\SOFTWARE\WayfinchLab' 'Kind' 'image'

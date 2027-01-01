# SPDX-License-Identifier: MPL-2.0
# Interrupt only the network utility belonging to this temporary, headless
# browser. Keep process handles open through verification and termination.
param(
    [Parameter(Mandatory)][int]$BrowserProcess,
    [Parameter(Mandatory)][int]$ServiceProcess,
    [Parameter(Mandatory)][string]$TestFolder
)
$ErrorActionPreference = 'Stop'
if ($TestFolder -cnotmatch '^wayfinch-test-[a-zA-Z0-9]{6}$') {
    throw 'Expected a disposable browser test directory'
}
$target = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\target')).ProviderPath
$directory = Join-Path $target $TestFolder
$exe = Join-Path $directory 'browser\wayfinch.exe'
$data = Join-Path $directory 'network-restart'
foreach ($entry in @($directory, (Join-Path $directory 'browser'), $exe, $data)) {
    if ((Get-Item -LiteralPath $entry).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Refusing a redirected test directory or file'
    }
}
$browser = Get-Process -Id $BrowserProcess
$service = Get-Process -Id $ServiceProcess
$null = $browser.Handle
$null = $service.Handle
if ($service.Path -ne $exe -or $browser.Path -ne $exe) {
    throw 'Expected two processes from the same disposable test copy'
}
$parent = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$BrowserProcess" -OperationTimeoutSec 5
$child = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$ServiceProcess AND ParentProcessId=$BrowserProcess" -OperationTimeoutSec 5
if (!$parent -or !$child -or !$parent.CommandLine.Contains('--headless') -or
        !$parent.CommandLine.Contains('--remote-debugging-pipe') -or
        !$parent.CommandLine.Contains("--user-data-dir=$data") -or
        $child.CommandLine -notmatch '(?:^|\s)--type=utility(?:\s|$)' -or
        $child.CommandLine -notmatch '(?:^|\s)--utility-sub-type=network\.mojom\.NetworkService(?:\s|$)' -or
        $service.HasExited -or $browser.HasExited) {
    throw 'Could not confirm the network utility and its test parent'
}
$service.Kill()
if (!$service.WaitForExit(5000)) { throw 'The disposable network utility did not exit' }

# SPDX-License-Identifier: MPL-2.0
# The native menu is outside the page inspected by DevTools. Query only
# windows belonging to the child process that test-browser.mjs just started.
param(
    [Parameter(Mandatory)][int]$BrowserProcess,
    [Parameter(Mandatory)][string]$Executable,
    [ValidateSet('MenuFeatures', 'MenuSettings', 'MenuAdvanced', 'MenuAbout', 'MenuEngine',
                 'MenuSetup',
                 'StopRecall', 'Toolbar', 'ToolbarSettings', 'ToolbarFeatures')]
    [string]$CommandName = 'MenuFeatures'
)
$ErrorActionPreference = 'Stop'
if ((Get-Process -Id $BrowserProcess).Path -ne (Resolve-Path -LiteralPath $Executable).Path) {
    throw 'The browser process changed'
}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public static class WayfinchTestWindows {
    private delegate bool Callback(IntPtr handle, IntPtr data);
    [DllImport("user32.dll")]
    private static extern bool EnumWindows(Callback callback, IntPtr data);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr handle, out int pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern int GetClassName(IntPtr handle, StringBuilder name, int count);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr handle, StringBuilder title, int count);

    public static Dictionary<IntPtr,string> Get(int pid) {
        var windows = new Dictionary<IntPtr,string>();
        EnumWindows((window, unused) => {
            int owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner != pid) return true;
            var name = new StringBuilder(256);
            GetClassName(window, name, name.Capacity);
            if (name.ToString() != "Chrome_WidgetWin_1") return true;
            GetWindowText(window, name, name.Capacity);
            windows.Add(window, name.ToString());
            return true;
        }, IntPtr.Zero);
        return windows;
    }
}
'@
function Find-WayfinchControl($Root, $Property, [string]$Value) {
    $condition = [System.Windows.Automation.PropertyCondition]::new($Property, $Value)
    $result = $Root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
    if ($result -and $result.Current.ProcessId -eq $BrowserProcess -and
        -not $result.Current.IsOffscreen -and $result.Current.BoundingRectangle.Width -gt 0) {
        return $result
    }
}
$class = [System.Windows.Automation.AutomationElement]::ClassNameProperty
$name = [System.Windows.Automation.AutomationElement]::NameProperty
$toolbarAction = $CommandName.StartsWith('Toolbar')
$expandedHelp = $false
$deadline = [DateTime]::UtcNow.AddSeconds(5)
do {
    $windows = [WayfinchTestWindows]::Get($BrowserProcess)
    $title = $windows.Values | Where-Object { $_ -like '*Wayfinch*' } | Select-Object -First 1
    if ($title -and [regex]::Matches($title, 'Wayfinch').Count -eq 1) {
        foreach ($entry in $windows.GetEnumerator()) {
            if ($toolbarAction -ne [bool]$entry.Value) { continue }
            $window = [System.Windows.Automation.AutomationElement]::FromHandle($entry.Key)
            if ($toolbarAction) {
                # Scope the lookup to Views. Web content can use the same names.
                $toolbar = Find-WayfinchControl $window $class 'BraveToolbarView'
                if (-not $toolbar) { continue }
                $settings = Find-WayfinchControl $toolbar $class 'SettingsButton'
                if (-not $settings) { continue }
                $features = Find-WayfinchControl $toolbar $class 'FeaturesButton'
                if ($CommandName -eq 'Toolbar') {
                    $menu = Find-WayfinchControl $toolbar $class 'BraveBrowserAppMenuButton'
                    [ordered]@{
                        settings = $settings.Current.Name
                        features = $features.Current.Name
                        menu = $menu.Current.Name
                        home = [bool](Find-WayfinchControl $toolbar $class 'HomeButton')
                        bookmarkButton = [bool](Find-WayfinchControl $toolbar $class 'BraveBookmarkButton')
                        bookmarks = [bool](Find-WayfinchControl $window $class 'BraveBookmarkBarView')
                        sidebar = [bool](Find-WayfinchControl $window $class 'SidebarContainerView')
                        sidebarButton = [bool](Find-WayfinchControl $toolbar $class 'SidePanelButton')
                    } | ConvertTo-Json -Compress
                    exit 0
                }
                $item = if ($CommandName -eq 'ToolbarSettings') { $settings } else { $features }
            } elseif ($expandedHelp) {
                $item = Find-WayfinchControl $window $name 'About Wayfinch'
                if (-not $item) { continue }
                $engine = Find-WayfinchControl $window $name 'Brave engine info'
                if (-not $engine) {
                    throw 'The upstream build and update entry is missing'
                }
                if ((Find-WayfinchControl $window $name 'Report a broken site') -or
                    (Find-WayfinchControl $window $name 'Help center')) {
                    throw 'Help should only show Wayfinch and engine information'
                }
                if ($CommandName -eq 'MenuEngine') { $item = $engine }
            } else {
                $item = Find-WayfinchControl $window $name 'Wayfinch features'
                if (-not $item) { continue }
                $stop = Find-WayfinchControl $window $name 'Stop Recall recording'
                if ($CommandName -eq 'StopRecall') { $item = $stop }
                elseif ($stop) { throw 'Stop command was present without consent' }
                elseif ($CommandName -eq 'MenuSettings') {
                    $item = Find-WayfinchControl $window $name 'Settings'
                }
                elseif ($CommandName -eq 'MenuSetup') {
                    $item = Find-WayfinchControl $window $name 'Quick setup'
                }
                elseif ($CommandName -eq 'MenuAdvanced') {
                    $item = Find-WayfinchControl $window $name 'Advanced browser settings'
                }
                elseif ($CommandName -in 'MenuAbout', 'MenuEngine') {
                    if (Find-WayfinchControl $window $class 'SidebarShowOptionInMenuButton') {
                        throw 'Sidebar choices should be in Wayfinch Settings'
                    }
                    $help = Find-WayfinchControl $window $name 'Help'
                    if (-not $help) { continue }
                    $help.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
                    $expandedHelp = $true
                    continue
                }
            }
            if ($item) {
                $item.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                exit 0
            }
        }
    }
    Start-Sleep -Milliseconds 50
} while ([DateTime]::UtcNow -lt $deadline)
throw "Could not find $CommandName in a Wayfinch window. Window title was '$title'."

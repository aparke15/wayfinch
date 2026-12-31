# SPDX-License-Identifier: MPL-2.0
"""Source hooks for the development browser's executable and taskbar identity.

changes(src) validates every hook and returns the files that need new text.
It never writes. Official builds keep the upstream identities.
default_browser_identity.py connects the Windows development build to
the browser registration owned by Wayfinch Setup.
"""

from pathlib import Path
import re

SHELL = "chrome/browser/shell_integration_win.cc"
WINDOW = "chrome/browser/ui/views/frame/browser_window_property_manager_win.cc"
NAMES = "brave/chromium_src/chrome/common/chrome_constants.cc"
RELAUNCH = "brave/chromium_src/chrome/installer/util/util_constants.h"

EXECUTABLE = "wayfinch.exe"
APP_ID = "Wayfinch.Development"
DISPLAY_NAME = "Wayfinch Development"

BEGIN = "// wayfinch-shell-identity: begin\n"
END = "// wayfinch-shell-identity: end\n"
GUARD = "#if defined(_WIN32) && !defined(OFFICIAL_BUILD)\n"
BLOCK = re.compile(re.escape(BEGIN + GUARD) + "(?:(?!#else\n).*\n)*?#else\n"
                   "((?:(?!#endif\n).*\n)*?)#endif\n" + re.escape(END))

INCLUDE = '#include "chrome/common/pref_names.h"\n'
REQUIRES_SHORTCUT = ("      shortcut_manager &&\n"
                     "      profile->GetPrefs()->HasPrefPath(prefs::kProfileIconVersion) &&\n")
PROPERTIES = ("    shortcut_manager->GetShortcutProperties(profile->GetPath(), &command_line,\n"
              "                                            &pinned_name, &icon_path);\n")
RELAUNCH_NAME = ('#define kChromeExe             \\\n'
                 '  kChromeExe[] = L"brave.exe"; \\\n'
                 '  inline constexpr wchar_t kChromeExe_UnUsed\n')


def executable_hook(kind):
    old = (f"const base::FilePath::CharType kBrowserProcessExecutable{kind}[] =\n"
           '    FPL("brave.exe");\n'
           f"const base::FilePath::CharType kHelperProcessExecutable{kind}[] =\n"
           '    FPL("brave.exe");\n')
    return old, old.replace("brave.exe", EXECUTABLE)

# Each pair is upstream text and its development replacement. The original
# stays in the #else branch.
HOOKS = {
    # RelaunchChromeBrowserImpl constructs a path from installer::kChromeExe.
    # Keep that filename in sync with the actual process and the staged kit.
    RELAUNCH: [(RELAUNCH_NAME, RELAUNCH_NAME.replace("brave.exe", EXECUTABLE))],
    NAMES: [executable_hook("Name"), executable_hook("Path")],
    SHELL: [
        # Startup corrects the ID of existing taskbar pins for this executable.
        # It has to expect the same ID as the windows.
        ("    app_name = ShellUtil::GetBrowserModelId(is_per_user_install);\n",
         f'    app_name = L"{APP_ID}";\n'),
        # Upstream still appends the user data and profile directory names.
        ("  return GetAppUserModelIdImpl(\n"
         "      std::wstring(),\n"
         "      ShellUtil::GetBrowserModelId(InstallUtil::IsPerUserInstall()),\n"
         "      profile_path);\n",
         f'  return GetAppUserModelIdImpl(std::wstring(), L"{APP_ID}", profile_path);\n'),
    ],
    WINDOW: [
        (INCLUDE, '#include "base/base_paths.h"\n'
                  '#include "base/path_service.h"\n'
                  '#include "chrome/common/chrome_switches.h"\n' + INCLUDE),
        (REQUIRES_SHORTCUT, "      profile_manager &&\n"),
        (PROPERTIES,
         "    auto& storage = profile_manager->GetProfileAttributesStorage();\n"
         "    if (shortcut_manager &&\n"
         "        profile->GetPrefs()->HasPrefPath(prefs::kProfileIconVersion)) {\n"
         "      shortcut_manager->GetShortcutProperties(profile->GetPath(), &command_line,\n"
         "                                              &pinned_name, &icon_path);\n"
         "    } else {\n"
         "      // The unpacked kit uses a custom data directory, so the profile\n"
         "      // shortcut manager is normally absent. Populate the window's\n"
         "      // relaunch properties without creating a desktop shortcut.\n"
         "      command_line.SetProgram(base::PathService::CheckedGet(base::FILE_EXE));\n"
         "      command_line.AppendSwitchPath(switches::kProfileDirectory,\n"
         "                                    profile->GetPath().BaseName());\n"
         "    }\n"
         "    // A pin must reopen this user data directory. Use its resolved path,\n"
         "    // because the switch may be relative to another working directory.\n"
         "    const base::CommandLine& current = *base::CommandLine::ForCurrentProcess();\n"
         "    if (current.HasSwitch(switches::kUserDataDir)) {\n"
         "      command_line.AppendSwitchPath(switches::kUserDataDir,\n"
         "                                    profile->GetPath().DirName());\n"
         "    }\n"
         "    static constexpr const char* kLaunchSwitches[] = {\n"
         "        switches::kNoFirstRun, switches::kNoDefaultBrowserCheck};\n"
         "    command_line.CopySwitchesFrom(current, kLaunchSwitches);\n"
         f'    pinned_name = L"{DISPLAY_NAME}";\n'
         "    if (storage.GetNumberOfProfiles() > 1u) {\n"
         "      auto* entry = storage.GetProfileAttributesWithPath(profile->GetPath());\n"
         '      pinned_name = base::UTF16ToWide(entry->GetName()) + L" - " + pinned_name;\n'
         "    }\n"
         "    if (icon_path.empty() || storage.GetNumberOfProfiles() == 1u) {\n"
         "      icon_path = command_line.GetProgram();\n"
         "    }\n"),
    ],
}

# Text the hooks rely on, with its expected count in the unhooked source.
UPSTREAM = {
    NAMES: [('#if BUILDFLAG(IS_WIN)\n' + old + '#elif BUILDFLAG(IS_MAC)\n', 1)
            for old, _ in HOOKS[NAMES]],
    RELAUNCH: [("#undef kChromeExe\n", 1)],
    SHELL: [
        ("ShellUtil::GetBrowserModelId(", 2),
        ("  return GetAppUserModelIdImpl(install_static::GetBaseAppId(), app_name,\n", 1),
        ("  return GetAppUserModelIdImpl(prefix, app_name, profile_path);\n", 1),
    ],
    WINDOW: [
        (REQUIRES_SHORTCUT + "      profile_manager->GetProfileAttributesStorage()\n"
         "          .GetProfileAttributesWithPath(profile->GetPath())) {\n", 1),
        ("    base::CommandLine command_line(base::CommandLine::NO_PROGRAM);\n", 1),
        (PROPERTIES + "    command_line_string = command_line.GetCommandLineString();\n", 1),
        ("  ui::win::SetAppDetailsForWindow(app_id, icon_path, 0, command_line_string,\n"
         "                                  pinned_name, hwnd_);\n", 1),
    ],
}


def integrate(name, source):
    """Refresh this module's blocks, keeping all other text byte for byte."""
    source = BLOCK.sub(lambda found: found.group(1), source)
    if "wayfinch" in source.lower():
        raise ValueError(f"Unexpected existing Wayfinch hook in {name}")
    for text, count in [*UPSTREAM[name], *((old, 1) for old, _ in HOOKS[name])]:
        if source.count(text) != count:
            raise ValueError(f"Review upstream shell identity in {name} near {text.strip()}")
    for old, new in HOOKS[name]:
        source = source.replace(old, f"{BEGIN}{GUARD}{new}#else\n{old}#endif\n{END}")
    return source


def changes(src: Path) -> dict[Path, str]:
    """Return the new text of each file under src that is not up to date."""
    result = {}
    for name in HOOKS:
        path = Path(src) / name
        original = path.read_text(encoding="utf-8")
        updated = integrate(name, original)
        if updated != original:
            result[path] = updated
    return result

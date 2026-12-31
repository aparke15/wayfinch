# SPDX-License-Identifier: MPL-2.0
"""Source hooks that leave the default browser choice to Windows and the user.

Windows setup (windows/setup/WindowsShell.cs) registers the browser. These
hooks make the browser read that registration, and stop the inherited code that
registers Brave, changes the Windows default choice or prompts at startup.

changes(src) validates every hook and returns the files that need new text.
It never writes. Official builds keep the upstream behavior.
"""

from pathlib import Path
import re

SHELL_UTIL = "chrome/installer/util/shell_util.cc"
BRAVE_WORKER = "brave/browser/brave_shell_integration.cc"
SHELL = "chrome/browser/shell_integration.cc"
PROMPT = "chrome/browser/ui/startup/default_browser_prompt/default_browser_prompt.cc"

# These must match WindowsShell.cs. A test compares them.
DISPLAY_NAME = "Wayfinch Development"
APP_ID = "Wayfinch.Development"
PROG_ID = "WayfinchDevelopmentHTML"
CAPABILITIES = "Software\\Clients\\StartMenuInternet\\" + DISPLAY_NAME + "\\Capabilities"
COMMAND = "Software\\Classes\\" + PROG_ID + "\\shell\\open\\command"

BEGIN = "// wayfinch-default-browser: begin\n"
END = "// wayfinch-default-browser: end\n"
GUARD = "#if defined(_WIN32) && !defined(OFFICIAL_BUILD)\n"
LINES = "((?:(?!#else\n|#endif\n|" + re.escape(BEGIN) + ").*\n)*?)"
BLOCK = re.compile(re.escape(BEGIN + GUARD) + LINES + "(?:#else\n" + LINES + ")?#endif\n" + re.escape(END))


def wide(text):
    return 'L"' + text.replace("\\", "\\\\") + '"'


REGISTRATION = f"""\
// Windows setup owns the registration. The browser only reads it.
// Early returns test this constant so that the upstream code still compiles.
constexpr bool kWayfinchSetupOwnsRegistration = true;

// Returns whether setup registered this executable for the current user.
bool IsWayfinchRegistered(const base::FilePath& chrome_exe) {{
  std::wstring capabilities;
  std::wstring command;
  return RegKey(HKEY_CURRENT_USER, L"Software\\\\RegisteredApplications",
                KEY_QUERY_VALUE)
                 .ReadValue({wide(DISPLAY_NAME)}, &capabilities) ==
             ERROR_SUCCESS &&
         base::EqualsCaseInsensitiveASCII(
             capabilities,
             {wide(CAPABILITIES)}) &&
         RegKey(HKEY_CURRENT_USER,
                {wide(COMMAND)},
                KEY_QUERY_VALUE)
                 .ReadValue(L"", &command) == ERROR_SUCCESS &&
         base::FilePath::CompareEqualIgnoreCase(
             base::CommandLine::FromString(command).GetProgram().value(),
             chrome_exe.value());
}}

"""


def owned(result):
    return f"  if (kWayfinchSetupOwnsRegistration) {{\n    return {result};\n  }}\n"


# Each pair is an anchor and the development code added directly after it.
INSERTIONS = {
    SHELL_UTIL: [
        ("namespace {\n\n", REGISTRATION),
        # The name of the Windows Settings page to open.
        ("std::wstring GetApplicationName(const base::FilePath& chrome_exe) {\n",
         owned(wide(DISPLAY_NAME))),
        # Upstream claims http, https and .html again whenever it is the default.
        ("bool RegisterChromeAsDefaultXPStyle(int shell_change,\n"
         "                                    const base::FilePath& chrome_exe) {\n",
         owned("true")),
        # Never write or elevate. Callers continue only for a registered browser.
        ("bool RegisterChromeBrowserImpl(const base::FilePath& chrome_exe,\n"
         "                               const std::wstring& unique_suffix,\n"
         "                               bool elevate_if_not_admin,\n"
         "                               bool best_effort_no_rollback) {\n",
         owned("IsWayfinchRegistered(chrome_exe)")),
        ("std::wstring ShellUtil::GetBrowserModelId(bool is_per_user_install) {\n",
         owned(wide(APP_ID))),
        ("bool ShellUtil::RegisterChromeForProtocols(\n"
         "    const base::FilePath& chrome_exe,\n"
         "    const std::wstring& unique_suffix,\n"
         "    const ProtocolAssociations& protocol_associations,\n"
         "    bool elevate_if_not_admin) {\n",
         owned("false")),
        # Installed web apps still register, but keep the user's existing choice.
        ("    if (!AddRegistryEntries(HKEY_CURRENT_USER, entries))\n"
         "      success = false;\n\n",
         "    if (kWayfinchSetupOwnsRegistration) {\n      continue;\n    }\n"),
    ],
    SHELL: [
        ('#include "base/i18n/file_util_icu.h"\n#include "base/metrics/histogram.h"\n',
         '#include "base/path_service.h"\n'),
    ],
    PROMPT: [
        ("namespace {\n\n",
         "// Settings has an explicit action instead. As with a managed setting, the\n"
         "// callback does not run, because it leads to the taskbar and PDF prompts.\n"
         "constexpr bool kWayfinchSkipsDefaultPrompt = true;\n\n"),
        ("void ShowDefaultBrowserPrompt(Profile* profile,\n"
         "                              base::OnceCallback<void(bool)> done_callback) {\n",
         "  if (kWayfinchSkipsDefaultPrompt) {\n    return;\n  }\n"),
    ],
}

# Each pair is upstream text and its development replacement. The original
# stays in the #else branch.
REPLACEMENTS = {
    SHELL_UTIL: [
        ("  const std::wstring suffix =\n"
         "      ShellUtil::GetCurrentInstallationSuffix(chrome_exe);\n"
         "  const std::wstring browser_prog_id =\n"
         "      base::StrCat({install_static::GetBrowserProgIdPrefix(), suffix});\n"
         "  const std::wstring pdf_prog_id =\n"
         "      base::StrCat({install_static::GetPDFProgIdPrefix(), suffix});\n",
         "  // Another copy's registration does not make this copy the default.\n"
         "  const std::wstring browser_prog_id =\n"
         f"      IsWayfinchRegistered(chrome_exe) ? {wide(PROG_ID)} : L\"\";\n"
         "  const std::wstring& pdf_prog_id = browser_prog_id;\n"),
        ("  UpdateDefaultBrowserBeaconWithState(default_state);\n",
         "  // Do not record the state under Brave's registry key.\n"),
    ],
    BRAVE_WORKER: [
        ("  if (GetDefaultBrowserSetPermission() != SET_DEFAULT_NOT_ALLOWED) {\n"
         "    bool success = false;\n"
         "    const wchar_t* kAssociations[] = {L\"https\", L\"http\", L\".html\", L\".htm\"};\n"
         "    for (const wchar_t* association : kAssociations) {\n"
         "      success =\n"
         "          protocol_handler_utils::SetDefaultProtocolHandlerFor(association);\n"
         "      if (!success)\n"
         "        break;\n"
         "    }\n"
         "\n"
         "    if (success) {\n"
         "      std::move(on_finished_callback).Run();\n"
         "\n"
         "      // Notify shell to refresh icons\n"
         "      ::SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, nullptr, nullptr);\n"
         "      return;\n"
         "    }\n"
         "  }\n",
         "  // Only the user changes the default, in Windows Settings.\n"),
    ],
    SHELL: [
        ("  return internal::GetPlatformSpecificDefaultWebClientSetPermission(method);\n",
         "  // Setup registers the browser, but no other URL schemes. On Windows the\n"
         "  // register call only reads whether setup registered this executable.\n"
         "  if (method == internal::WebClientSetMethod::kDefaultSchemeHandler ||\n"
         "      !ShellUtil::RegisterChromeBrowser(\n"
         "          base::PathService::CheckedGet(base::FILE_EXE), std::wstring(),\n"
         "          /*elevate_if_not_admin=*/false)) {\n"
         "    return SET_DEFAULT_NOT_ALLOWED;\n"
         "  }\n"
         "  return internal::GetPlatformSpecificDefaultWebClientSetPermission(method);\n"),
    ],
}

# Text the hooks rely on, with its expected count in the unhooked source. A
# changed count means a new caller or registry write that needs a review.
UPSTREAM = {
    SHELL_UTIL: [
        ("using base::win::RegKey;\n", 1),
        ("AddRegistryEntries(", 14),
        ("DeleteRegistryValue(", 3),
        ("GetProtocolUserChoiceEntry(", 2),
        ("GetApplicationName(", 3),
        ("GetInstallationSpecificSuffix(", 5),
        ("RegisterChromeAsDefaultXPStyle(", 2),
        ("RegisterChromeBrowserImpl(", 3),
        ("RegisterChromeForProtocols(", 2),
        ("UpdateDefaultBrowserBeacon", 1),
        ("browser_prog_id.compare(current_app)", 1),
        ("pdf_prog_id.compare(current_app)", 1),
        ("LaunchSettingsDefaultApps(", 2),
    ],
    BRAVE_WORKER: [
        ("SetDefaultProtocolHandlerFor(", 1),
        ("#endif\n  DefaultBrowserWorker::SetAsDefaultImpl(std::move(on_finished_callback));\n", 1),
    ],
    SHELL: [
        ("GetPlatformSpecificDefaultWebClientSetPermission(", 1),
        ('#include "chrome/installer/util/shell_util.h"\n', 1),
        ("base/path_service.h", 0),
    ],
    PROMPT: [
        ("  if (g_browser_process->local_state()->IsManagedPreference(\n"
         "          prefs::kDefaultBrowserSettingEnabled)) {\n", 1),
        ("MaybeShowPrompt()", 1),
    ],
}
FILES = tuple(UPSTREAM)


def integrate(name, source):
    """Refresh this module's blocks, keeping all other text byte for byte."""
    source = BLOCK.sub(lambda found: found.group(2) or "", source)
    if "wayfinch" in source.lower():
        raise ValueError(f"Unexpected existing Wayfinch hook in {name}")
    insertions, replacements = INSERTIONS.get(name, []), REPLACEMENTS.get(name, [])
    for text, count in [*UPSTREAM[name], *((old, 1) for old, _ in insertions + replacements)]:
        if source.count(text) != count:
            raise ValueError(f"Review upstream default browser code in {name} near {text.strip()}")
    for old, new in replacements:
        source = source.replace(old, f"{BEGIN}{GUARD}{new}#else\n{old}#endif\n{END}")
    for old, new in insertions:
        source = source.replace(old, f"{old}{BEGIN}{GUARD}{new}#endif\n{END}")
    return source


def changes(src: Path) -> dict[Path, str]:
    """Return the new text of each file under src that is not up to date."""
    result = {}
    for name in FILES:
        path = Path(src) / name
        original = path.read_text(encoding="utf-8")
        updated = integrate(name, original)
        if updated != original:
            result[path] = updated
    return result

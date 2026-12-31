# SPDX-License-Identifier: MPL-2.0
r"""Source hooks for the development browser's own default profile directory.

Without --user-data-dir, a headless temporary directory or a UserDataDir
policy, the browser uses %LOCALAPPDATA%\Wayfinch\Development\User Data. The
early chrome_elf lookup and the later chrome:: paths must name the same place.

changes(src) validates every hook and returns the files that need new text.
It never writes. Official builds keep the upstream paths. This module
leaves install locations, registry keys and policy lookups unchanged.
"""

from pathlib import Path

EARLY = "brave/chromium_src/chrome/install_static/user_data_dir.cc"
COMMON = "chrome/common/chrome_paths_win.cc"
# Only read, to confirm which calls reach the override in EARLY.
UPSTREAM_EARLY = "chrome/install_static/user_data_dir.cc"

# Takes the place of "BraveSoftware\Brave-Browser-Development". This is C++
# source text, so the separator is escaped.
SUBDIRECTORY = r'L"Wayfinch\\Development"'

BEGIN = "// wayfinch-profile-paths: begin\n"
END = "// wayfinch-profile-paths: end\n"
GUARD = "#if defined(_WIN32) && !defined(OFFICIAL_BUILD)\n"

APPEND = "  AppendChromeInstallSubDirectory(mode, include_suffix, path);\n"
EARLY_ANCHOR = ("std::wstring& BraveAppendChromeInstallSubDirectory(const InstallConstants& mode,\n"
                "                                                   bool include_suffix,\n"
                "                                                   std::wstring* path) {\n"
                + APPEND)
EARLY_HOOK = (BEGIN + GUARD +
              "  // Only the default user data directory asks for the suffix. Policy lookups\n"
              "  // do not, and keep the upstream key.\n"
              "  if (include_suffix) {\n"
              f"    return path->append({SUBDIRECTORY});\n"
              "  }\n"
              "#endif\n" + END)

SUBDIR = "  *result = result->Append(install_static::GetChromeInstallSubDirectory());\n"
COMMON_HOOK = (BEGIN + GUARD +
               f"  *result = result->Append({SUBDIRECTORY});\n"
               "#else\n" + SUBDIR + "#endif\n" + END)


def common_function(name, key, subdirectory):
    return (f"bool {name}(base::FilePath* result) {{\n"
            f"  if (!base::PathService::Get(base::{key}, result))\n"
            "    return false;\n"
            + subdirectory +
            "  *result = result->Append(chrome::kUserDataDirname);\n"
            "  return true;\n"
            "}\n")


FUNCTIONS = [("GetDefaultUserDataDirectory", "DIR_LOCAL_APP_DATA"),
             ("GetDefaultRoamingUserDataDirectory", "DIR_ROAMING_APP_DATA")]

# Each pair is upstream text and its hooked replacement.
HOOKS = {
    EARLY: [(EARLY_ANCHOR, EARLY_ANCHOR.replace(APPEND, EARLY_HOOK + APPEND))],
    COMMON: [(common_function(*names, SUBDIR), common_function(*names, COMMON_HOOK))
             for names in FUNCTIONS],
}

# Text the hooks rely on, with its expected count in the unhooked source.
UPSTREAM = {
    EARLY: [
        ("#define AppendChromeInstallSubDirectory BraveAppendChromeInstallSubDirectory\n\n"
         "#include <chrome/install_static/user_data_dir.cc>\n\n"
         "#undef AppendChromeInstallSubDirectory\n", 1),
    ],
    COMMON: [("install_static::GetChromeInstallSubDirectory()", 2)],
    UPSTREAM_EARLY: [
        ("AppendChromeInstallSubDirectory(", 2),
        ('  std::wstring policies_path = L"SOFTWARE\\\\Policies\\\\";\n'
         "  AppendChromeInstallSubDirectory(mode, false /* !include_suffix */,\n"
         "                                  &policies_path);\n", 1),
        ("  if ((*result)[result->length() - 1] != L'\\\\')\n"
         "    result->push_back(L'\\\\');\n"
         "  AppendChromeInstallSubDirectory(mode, true /* include_suffix */, result);\n"
         "  result->push_back(L'\\\\');\n"
         '  result->append(L"User Data");\n', 1),
    ],
}


def integrate(name, source):
    """Return source with this module's current hooks, or raise on any drift."""
    hooks = HOOKS.get(name, [])
    plain = source
    for old, new in hooks:
        plain = plain.replace(new, old)
    # Anything left is an outdated, edited or duplicated hook.
    if "wayfinch" in plain.lower():
        raise ValueError(f"Unexpected existing Wayfinch hook in {name}")
    for text, count in [*UPSTREAM[name], *((old, 1) for old, _ in hooks)]:
        if plain.count(text) != count:
            raise ValueError(f"Review upstream profile paths in {name} near {text.strip()}")
    for old, new in hooks:
        plain = plain.replace(old, new)
    return plain


def changes(src: Path) -> dict[Path, str]:
    """Return the new text of each file under src that is not up to date."""
    result = {}
    for name in UPSTREAM:
        path = Path(src) / name
        original = path.read_text(encoding="utf-8")
        updated = integrate(name, original)
        if updated != original:
            result[path] = updated
    return result

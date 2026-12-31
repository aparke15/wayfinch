# SPDX-License-Identifier: MPL-2.0
r"""Source hook for the development browser's own clean exit backup.

On Windows, Chromium keeps a duplicate of its clean exit marker in the registry
and only compares the two for a consistency histogram. Development builds keep
theirs in HKCU\Software\Wayfinch\Development\StabilityMetrics, so they do not
share it with a Brave developer build.

changes(src) validates the hook and returns the file if it needs new text.
It never writes. Official builds, other platforms and every other registry
path keep the upstream code.
"""

from pathlib import Path

CLIENT = "chrome/browser/metrics/chrome_metrics_services_manager_client.cc"

# Relative to HKEY_CURRENT_USER. This is C++ source text, so the separators
# are escaped.
KEY = r'L"Software\\Wayfinch\\Development\\StabilityMetrics"'

BEGIN = "// wayfinch-stability-identity: begin\n"
END = "// wayfinch-stability-identity: end\n"
GUARD = "#if defined(_WIN32) && !defined(OFFICIAL_BUILD)\n"

RETURN = '  return install_static::GetRegistryPath().append(L"\\\\StabilityMetrics");\n'
HOOK = BEGIN + GUARD + f"  return {KEY};\n" + "#else\n" + RETURN + "#endif\n" + END


def key_function(body):
    return ("std::wstring GetRegistryBackupKey() {\n"
            "#if BUILDFLAG(IS_WIN)\n"
            + body +
            "#else\n"
            "  return std::wstring();\n"
            "#endif\n"
            "}\n")


# Upstream text and its hooked replacement.
HOOKS = {CLIENT: [(key_function(RETURN), key_function(HOOK))]}

# Text the hook relies on, with its expected count in the unhooked source.
UPSTREAM = {
    CLIENT: [
        # The definition and its only caller.
        ("GetRegistryBackupKey()", 2),
        ("    metrics_state_manager_ = metrics::MetricsStateManager::Create(\n"
         "        local_state_, enabled_state_provider_.get(), GetRegistryBackupKey(),\n", 1),
        ("GetRegistryPath()", 1),
        ("StabilityMetrics", 1),
    ],
}


def integrate(name, source):
    """Return source with this module's current hook, or raise on any drift."""
    plain = source
    for old, new in HOOKS[name]:
        plain = plain.replace(new, old)
    # Anything left is an outdated, edited or duplicated hook.
    if "wayfinch" in plain.lower():
        raise ValueError(f"Unexpected existing Wayfinch hook in {name}")
    for text, count in [*UPSTREAM[name], *((old, 1) for old, _ in HOOKS[name])]:
        if plain.count(text) != count:
            raise ValueError(f"Review upstream clean exit backup in {name} near {text.strip()}")
    for old, new in HOOKS[name]:
        plain = plain.replace(old, new)
    return plain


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

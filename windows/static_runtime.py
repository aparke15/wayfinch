# SPDX-License-Identifier: MPL-2.0
"""Select the Windows x64 test runtime from the pinned non-component build.

The engine build directory also contains test drivers, tools and SDK files.
Only the reviewed runtime files go into the browser. Nothing here grants
permission to publish a build or to load a feature.
"""

import mmap
from pathlib import Path
import re
import stat
import struct

if __package__:
    from . import engine, identity_channels
else:
    import engine
    import identity_channels


SETTINGS = {
    "target_os": '"win"', "target_cpu": '"x64"', "brave_channel": '"development"',
    "wayfinch_static_build": "true", "is_component_build": "false",
    "is_official_build": "false", "is_debug": "false", "dcheck_always_on": "false",
    "skip_signing": "true", "enable_updater": "false", "enable_update_notifications": "false",
    "symbol_level": "0", "blink_symbol_level": "0", "v8_symbol_level": "0",
}

# Reviewed against chrome/installer/mini_installer/chrome.release and the
# runtime dependencies of //chrome:chrome in the pinned build. Keep the same
# en-US test surface as the preview. Feature DLLs live outside the browser.
FILES = frozenset({
    "wayfinch.exe", "wayfinch.dll", "chrome.dll", "chrome_elf.dll", "chrome_wer.dll",
    "eventlog_provider.dll", "vcruntime140.dll", "vcruntime140_1.dll",
    "d3dcompiler_47.dll", "dxcompiler.dll", "libEGL.dll", "libGLESv2.dll",
    "vk_swiftshader.dll", "vk_swiftshader_icd.json", "vulkan-1.dll",
    "icudtl.dat", "snapshot_blob.bin", "v8_context_snapshot.bin",
    "resources.pak", "chrome_100_percent.pak", "chrome_200_percent.pak",
    "brave_resources.pak", "brave_100_percent.pak", "brave_200_percent.pak",
    "locales/en-US.pak", "locales/en-US_FEMININE.pak", "locales/en-US_MASCULINE.pak",
    "locales/en-US_NEUTER.pak",
})
MANIFEST = re.compile(r"[0-9]+(?:\.[0-9]+){3}\.manifest")


def is_static_output(source):
    if source.name.casefold() == engine.STATIC_OUT.casefold():
        return True
    generated = source / "args_generated.gni"
    if not generated.is_file():
        return False  # A copy of a previously staged kit has no GN output.
    text = generated.read_text(encoding="utf-8")
    return bool(re.search(r"^\s*(wayfinch_static_build\s*=\s*true|is_component_build\s*=\s*false)\b",
                          text, re.M))


def check_settings(generated):
    """Reject a partial, conflicting or wrong-channel build description."""
    seen = set()
    for line in generated.splitlines():
        key, _, value = line.partition("=")
        key = key.strip()
        if key not in SETTINGS:
            continue
        if key in seen or value.strip() != SETTINGS[key]:
            raise ValueError(f"Unexpected static build setting: {key}")
        seen.add(key)
    missing = SETTINGS.keys() - seen
    if missing:
        raise ValueError(f"Missing static build settings: {', '.join(sorted(missing))}")


def identity_markers():
    """Check the early profile path independently of the main browser DLL."""
    preview = identity_channels.values(identity_channels.load(), "preview")
    profile = preview["user_data_dir"].removeprefix("%LOCALAPPDATA%\\").removesuffix("\\User Data")
    return {
        "wayfinch.exe": (preview["display_name"], preview["executable"]),
        "chrome_elf.dll": (profile,),
        "chrome.dll": (preview["app_user_model_id"], preview["html_prog_id"],
                       preview["stability_key"].removeprefix("HKCU\\")),
    }


def check_binary(path, markers):
    """Inspect the file without loading it. A string check is only a build sanity check."""
    with path.open("rb") as file, mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ) as data:
        if len(data) < 64 or data[:2] != b"MZ":
            raise ValueError(f"Missing executable header in {path.name}")
        pe, = struct.unpack_from("<I", data, 60)
        if data[pe:pe + 6] != b"PE\0\0\x64\x86" or data[pe + 24:pe + 26] != b"\x0b\x02":
            raise ValueError(f"Expected a Windows x64 binary: {path.name}")
        for marker in markers:
            if data.find((marker + "\0").encode("utf-16-le")) < 0:
                raise ValueError(f"Missing preview identity in {path.name}: {marker}")


def check_path(path, *, directory=False):
    info = path.lstat()
    test = stat.S_ISDIR if directory else stat.S_ISREG
    if (not test(info.st_mode) or (not directory and not info.st_size)
            or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise ValueError(f"Expected a local static runtime {'directory' if directory else 'file'}: {path.name}")


def select(source: Path):
    """Return checked source files. Do the checks before creating the staging folder."""
    check_path(source, directory=True)
    generated = source / "args_generated.gni"
    check_path(generated)
    check_settings(generated.read_text(encoding="utf-8"))
    args = source / "args.gn"
    check_path(args)
    if args.read_text(encoding="utf-8") != engine.build_arguments(source):
        raise ValueError("Unexpected overrides in static args.gn")
    check_path(source / "chrome.exe")  # Compare the renamed copy before staging.
    check_path(source / "locales", directory=True)
    manifests = [p.name for p in source.glob("*.manifest") if MANIFEST.fullmatch(p.name)]
    if len(manifests) != 1:
        raise ValueError("Expected one browser version manifest in the static build")
    files = [source / name for name in sorted(FILES.union(manifests))]
    expected = identity_markers()
    for path in files:
        check_path(path)
        if path.suffix in (".dll", ".exe"):
            check_binary(path, expected.get(path.name, ()))
    return files

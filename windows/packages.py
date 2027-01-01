# SPDX-License-Identifier: MPL-2.0
"""Build an offline Windows kit. Install only the requested first-party DLLs."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import tomllib

if __package__:
    from . import static_runtime
else:
    import static_runtime

ROOT = Path(__file__).resolve().parents[1]
KIT = ROOT / "target" / "wayfinch-kit"
MODULES = ("blocking", "recall")
PRIVILEGES = {"blocking": ["network-filter"], "recall": ["page-read", "profile-storage"]}

# Keep in sync with chrome/installer/setup/configure_app_container_sandbox.cc.
# The component copy skips the installer, but its sandboxed utilities still
# require the chromeInstallFiles and lpacChromeInstallFiles capabilities.
INSTALL_CAPABILITIES = (
    "S-1-15-3-1024-3424233489-972189580-2057154623-747635277-1604371224-316187997-3786583170-1043257646",
    "S-1-15-3-1024-2302894289-466761758-1166120688-1039016420-2430351297-4240214049-4028510897-3317428798",
)


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def install_file(source, destination, expected):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as staging:
        new = Path(staging) / destination.name
        shutil.copyfile(source, new)
        if digest(new) != expected:
            raise ValueError(f"{source.name} did not match this build")
        new.replace(destination)


def build(kit, selected, *, portable_build=None):
    if os.name != "nt":
        raise SystemExit("Build the Windows kit on Windows")
    if set(selected) - set(MODULES):
        raise ValueError("Unknown package requested")
    if portable_build is not None:
        check_portable_build(portable_build)
        if (kit / "browser").exists():
            raise ValueError("Use a fresh portable kit and compile the host with its catalog")
    kit.mkdir(parents=True, exist_ok=True)
    directory = kit / "packages"
    if directory.resolve() != kit.resolve() / "packages":
        raise ValueError("Refusing a redirected package directory")
    catalog = kit / "catalog.json"
    previous = json.loads(catalog.read_text(encoding="utf-8")) if catalog.exists() else {}
    # Cargo reuses one output filename. Keep every new DLL and its pins
    # together until the last build succeeds, even for a base-only rebuild.
    with tempfile.TemporaryDirectory(dir=kit) as temp:
        staged = Path(temp)
        assemble(staged, selected, portable_build=portable_build)
        publish(kit, staged, previous)


def _user_rust_flags(cargo_home):
    """Return the caller's flags. Setting ours makes Cargo ignore every other source."""
    if "CARGO_ENCODED_RUSTFLAGS" in os.environ:
        return [flag for flag in os.environ["CARGO_ENCODED_RUSTFLAGS"].split("\x1f") if flag]
    if "RUSTFLAGS" in os.environ:
        return [flag for flag in os.environ["RUSTFLAGS"].split(" ") if flag]
    # Configured flags can depend on the target and on merged files. Stop
    # rather than guess at them or silently build without them.
    found = [name for name in os.environ if name == "CARGO_BUILD_RUSTFLAGS"
             or (name.startswith("CARGO_TARGET_") and name.endswith("_RUSTFLAGS"))]
    directories = [*(folder / ".cargo" for folder in (ROOT, *ROOT.parents)), cargo_home]
    for file in (folder / name for folder in directories for name in ("config", "config.toml")):
        if file.is_file():
            config = tomllib.loads(file.read_text(encoding="utf-8"))
            tables = [config.get("build", {}), *config.get("target", {}).values()]
            if any("rustflags" in table for table in tables if isinstance(table, dict)):
                found.append(str(file))
    if found:
        raise ValueError("Move these Rust flags to RUSTFLAGS, or set RUSTFLAGS to a single space "
                         "to build without them: " + ", ".join(dict.fromkeys(found)))
    return []


def rust_flags():
    """Keep local paths and link times out of the DLLs."""
    home = Path.home()
    # Cargo reads relative values from its working directory, which is ROOT.
    cargo = ROOT / (os.environ.get("CARGO_HOME") or home / ".cargo")
    rustup = ROOT / (os.environ.get("RUSTUP_HOME") or home / ".rustup")
    names = {}
    for path, name in ((home, "/home"), (rustup, "/rustup"), (cargo, "/cargo"),
                       (ROOT, "/wayfinch"), (ROOT / "target", "/build")):
        # Tools may report either side of a junction.
        names[path] = names[path.resolve()] = name
    # Keep a crate's name and version for the notice inventory, but omit the
    # machine's registry cache prefix. Older kits use /cargo/registry/src/…
    for index in sorted((cargo / "registry" / "src").glob("index.crates.io-*")):
        if index.is_dir():
            names[index] = names[index.resolve()] = "/crates"
    # rustc applies the last matching prefix, so nested directories go last.
    remaps = [f"--remap-path-prefix={path}={names[path]}"
              for path in sorted(names, key=lambda path: len(path.parts))]
    return [*_user_rust_flags(cargo), *remaps, "-Clink-arg=/Brepro"]


def check_portable_build(number):
    if type(number) is not int or not 1 <= number <= 65535:
        raise ValueError("Choose a portable test build number from 1 to 65535")


def portable_entries(number, pins, sizes):
    """The test host supports just its own build and the two reviewed privilege sets."""
    check_portable_build(number)
    entries = []
    for name in MODULES:
        if name in pins:
            if not 0 < sizes[name] <= 64 << 20:
                raise ValueError(f"Bad module size for {name}")
            entries.append({"id": name, "version": f"0.1.{number}", "size": sizes[name],
                            "sha256": pins[name], "host": {"min_build": number, "max_build": number},
                            "privileges": PRIVILEGES[name]})
    return entries


def portable_id(number, pins, sizes):
    # The packer checks this marker in the compiled image. Changing the build
    # number, reviewed privileges or any binary requires rebuilding the host.
    catalog = {"base": pins["base"], "build": number, "modules": portable_entries(number, pins, sizes)}
    data = json.dumps(catalog, separators=(",", ":"), sort_keys=True).encode("ascii")
    return f"Wayfinch.Portable.1.{number}." + hashlib.sha256(data).hexdigest()


def package_header(pins, sizes, portable_build=None):
    header = ["// Generated by windows/packages.py", "#pragma once"]
    for name in MODULES:
        header.append(f'inline constexpr char k{name.title()}Hash[] = "{pins.get(name, "")}";')
        header.append(f"inline constexpr int k{name.title()}Bytes = {sizes.get(name, 0)};")
    if portable_build is not None:
        header.append(f'#define WAYFINCH_PORTABLE_CATALOG "{portable_id(portable_build, pins, sizes)}"')
    return header


def assemble(kit, selected, *, portable_build=None):
    pins = {}
    env = {**os.environ, "CARGO_ENCODED_RUSTFLAGS": "\x1f".join(rust_flags()), "CARGO_INCREMENTAL": "0"}
    # Separate cargo invocations prevent feature unification across packages.
    for name in [*dict.fromkeys(selected), "base"]:
        args = ["cargo", "build", "--locked", "--release", "-p", "wayfinch-ffi",
                "--no-default-features", "--target-dir", str(ROOT / "target")]
        if name != "base":
            args.extend(["--features", name])
        subprocess.run(args, cwd=ROOT, check=True, env=env)
        output = ROOT / "target" / "release"
        dll = output / "wayfinch.dll"
        pins[name] = digest(dll)
        if name == "base":
            shutil.copyfile(dll, kit / "wayfinch.dll")
            shutil.copyfile(output / "wayfinch.dll.lib", kit / "wayfinch.dll.lib")
        else:
            install_file(dll, kit / "packages" / f"{name}.dll", pins[name])
    # The browser compiles the pins into its own image. The JSON copy serves
    # the offline installer only and cannot authorize a DLL at runtime.
    sizes = {name: (kit / "packages" / f"{name}.dll").stat().st_size for name in MODULES if name in pins}
    header = package_header(pins, sizes, portable_build)
    (kit / "package_hashes.h").write_text("\n".join(header) + "\n", encoding="utf-8")
    (kit / "catalog.json").write_text(json.dumps(pins, indent=2) + "\n", encoding="utf-8")


def publish(kit, staged, previous):
    files = []
    for name in MODULES:
        rel = Path("packages") / f"{name}.dll"
        old = kit / rel
        if old.is_symlink() or (old.exists() and digest(old) != previous.get(name)):
            if (staged / rel).exists():
                raise ValueError(f"Refusing to replace an unrecognized file at {old}")
            continue
        if old.exists() or (staged / rel).exists():
            files.append(rel)
    files.extend(map(Path, ["wayfinch.dll", "wayfinch.dll.lib", "package_hashes.h", "catalog.json"]))

    # Only generated kit files participate. Keep the old catalog until last
    # and restore prior files on ordinary I/O failures, e.g. a locked DLL.
    backup = staged / "previous"
    updated = []
    try:
        for rel in files:
            old, new, saved = kit / rel, staged / rel, backup / rel
            if old.exists():
                saved.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(old, saved)
            if new.exists():
                old.parent.mkdir(parents=True, exist_ok=True)
                new.replace(old)
            else:
                old.unlink()
            updated.append(rel)
    except OSError:
        for rel in reversed(updated):
            saved = backup / rel
            if saved.exists():
                saved.replace(kit / rel)
            else:
                (kit / rel).unlink(missing_ok=True)
        raise


def _configure_app_container(directory):
    """Set read and execute on the fresh runtime, before creating its files."""
    if os.name != "nt":
        return
    tool = Path(os.environ["SystemRoot"]) / "System32" / "icacls.exe"
    grants = [f"*{sid}:(OI)(CI)(RX)" for sid in INSTALL_CAPABILITIES]
    subprocess.run([str(tool), str(directory.absolute()), "/grant", *grants, "/L", "/Q"],
                   check=True, stdout=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)


def stage_browser(source, destination, *, static=False):
    """Stage the x64 runtime into a fresh development folder."""
    for name in ("wayfinch.exe", "chrome.dll", "chrome_elf.dll", "wayfinch.dll"):
        if not (source / name).is_file():
            raise ValueError(f"The prepared runtime is missing {name}")
    # Never fall back to the component wildcards for a static engine output,
    # even if the caller omitted --static. Existing kits can still be copied.
    if static or static_runtime.is_static_output(source):
        files = static_runtime.select(source)
    else:
        patterns = ("wayfinch.exe", "*.dll", "*.manifest", "*.pak", "*.bin", "icudtl.dat",
                    "vk_swiftshader_icd.json", "locales/*.pak")
        files = [file for pattern in patterns for file in source.glob(pattern)]
    # The GN output has both files. A kit staged from it contains only the
    # Wayfinch copy and can itself be the source for isolated browser tests.
    if (source / "chrome.exe").exists() and digest(source / "chrome.exe") != digest(source / "wayfinch.exe"):
        raise ValueError("Stale wayfinch.exe. Rebuild the wayfinch target before staging.")
    destination.mkdir(parents=True, exist_ok=False)
    # Scope the inherited rules to this new directory. Profiles, the package
    # catalog and the rest of the kit are siblings of the runtime.
    try:
        _configure_app_container(destination)
    except (OSError, subprocess.CalledProcessError) as exc:
        destination.rmdir()
        raise ValueError("Could not configure Windows AppContainer access to the browser runtime") from exc
    for file in files:
        output = destination / file.relative_to(source)
        output.parent.mkdir(exist_ok=True)
        shutil.copyfile(file, output)


def deploy(kit, app, selected, remove=False):
    if not (app / "wayfinch.dll").is_file():
        raise ValueError("Select the directory of a Wayfinch development build")
    pins = json.loads((kit / "catalog.json").read_text(encoding="utf-8"))
    if digest(app / "wayfinch.dll") != pins["base"]:
        raise ValueError("The browser and kit have different base builds")
    directory = app / "wayfinch-modules"
    if directory.resolve() != app.resolve() / "wayfinch-modules":
        raise ValueError("Refusing a redirected module directory")
    for name in dict.fromkeys(selected):
        if name not in MODULES or name not in pins:
            raise ValueError(f"No module named {name} in this kit")
        target = directory / f"{name}.dll"
        if target.is_symlink() or (target.exists() and digest(target) != pins[name]):
            raise ValueError(f"Refusing to replace an unrecognized file at {target}")
        if remove:
            target.unlink(missing_ok=True)
        else:
            install_file(kit / "packages" / target.name, target, pins[name])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kit", type=Path, default=KIT, help="Directory of this offline build")
    commands = parser.add_subparsers(dest="command", required=True)
    make = commands.add_parser("build")
    make.add_argument("--portable-build", type=int, help="Opt in to the separate offline test kit, build 1–65535")
    make.add_argument("modules", nargs="*", metavar="MODULE")
    stage = commands.add_parser("stage")
    stage.add_argument("app", type=Path, help="Prepared x64 engine output")
    stage.add_argument("--static", action="store_true",
                       help="require the optimized test build and its reviewed runtime files")
    stage.add_argument("--destination", type=Path)
    for action in ("install", "remove"):
        command = commands.add_parser(action)
        command.add_argument("app", type=Path)
        command.add_argument("modules", nargs="+", choices=MODULES)
    args = parser.parse_args()
    if args.command == "stage":
        # A verified portable copy keeps only the runtime's core DLL. Test
        # restaging must not require a second, unused copy beside the browser.
        original = args.kit / "wayfinch.dll"
        if not original.exists() and args.app.resolve() == (args.kit / "browser").resolve():
            expected = json.loads((args.kit / "catalog.json").read_text(encoding="utf-8"))["base"]
        else:
            expected = digest(original)
        if digest(args.app / "wayfinch.dll") != expected:
            parser.error("The browser and the current kit have different base builds")
        stage_browser(args.app, args.destination or args.kit / "browser", static=args.static)
        return
    if set(args.modules) - set(MODULES):
        parser.error("Choose from " + ", ".join(MODULES))
    if args.command == "build":
        build(args.kit, args.modules, portable_build=args.portable_build)
    else:
        deploy(args.kit, args.app, args.modules, args.command == "remove")


if __name__ == "__main__":
    main()

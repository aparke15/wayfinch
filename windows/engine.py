# SPDX-License-Identifier: MPL-2.0
"""Fetch, build and compare the pinned Brave engine. See docs/build-recipe.md.

  engine.py fetch ROOT              clone and sync the pinned revisions into ROOT/src
  engine.py build ROOT --kit KIT    build the development component browser
  engine.py build ROOT --kit KIT --static
                                    build an optimized non-component test browser
  engine.py compare OLD NEW         explain differences between two browser folders

ROOT must be new and outside your home folder, because the engine embeds its path.
Everything is written under ROOT. Compare only reads. Nothing is installed.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import zipfile

BRAVE_URL = "https://github.com/brave/brave-core.git"
BRAVE_TAG = "v1.104.24"
BRAVE_COMMIT = "15d44e3740adcdc6ebbc71a2186b5e576e50e42f"
CHROMIUM_COMMIT = "c63758ea9983d2ff472db32bdb71892d3cae06c5"  # 160.0.8195.60
# Brave takes the newest depot_tools unless its .env file names a revision.
DEPOT_TOOLS_COMMIT = "5155865cca5e79641f6f1c731279a428e2aa1b63"
NODE = (26, 13, 1)
PNPM = (11, 28, 11)
OUT = "Wayfinch"
STATIC_OUT = "WayfinchStatic"
LEAN = 'import("//wayfinch/lean.gni")'
# Both link modes use lean.gni and omit symbols from the runtime.
GN = ("symbol_level:0", "blink_symbol_level:0", "v8_symbol_level:0")
STATIC_GN = ("wayfinch_static_build:true", "dcheck_always_on:false", "enable_updater:false")
# Git settings for this process only. Chromium needs long paths and unconverted line endings.
GIT = {"core.autocrlf": "false", "core.filemode": "false", "core.longpaths": "true"}


def fail(message):
    raise SystemExit(f"engine.py: {message}")


def version(text):
    return tuple(int(n) for n in re.findall(r"\d+", text)[:3])


def environment(root, vs, base=None):
    env = dict(os.environ if base is None else base)
    env.update({"DEPOT_TOOLS_WIN_TOOLCHAIN": "0", "DEPOT_TOOLS_COLLECT_METRICS": "0",
                "GYP_MSVS_VERSION": "2026", "vs2026_install": str(vs),
                "pnpm_config_store_dir": str(root / "pnpm-store"), "GIT_CONFIG_COUNT": str(len(GIT))})
    for index, (key, value) in enumerate(GIT.items()):
        env[f"GIT_CONFIG_KEY_{index}"], env[f"GIT_CONFIG_VALUE_{index}"] = key, value
    return env


def tool(name, env):
    found = shutil.which(name, path=env.get("PATH"))
    if not found:
        fail(f"{name} is not on PATH")
    return found


def run(command, cwd, env):
    print(">", subprocess.list2cmdline([str(c) for c in command]), flush=True)
    result = subprocess.run([str(c) for c in command], cwd=cwd, env=env)
    if result.returncode:
        fail(f"exit code {result.returncode} from {command[0]}")


def output(command, cwd, env):
    return subprocess.run(command, cwd=cwd, env=env, capture_output=True, text=True, check=True).stdout.strip()


def check_tools(env):
    """Brave's own check is similar, but a hook may find an older pnpm much later."""
    for name, least in (("node", NODE), ("pnpm", PNPM)):
        found = version(output([tool(name, env), "--version"], None, env))
        if found < least or (name == "node" and found[0] != least[0]):
            fail(f"{name} {'.'.join(map(str, found))} found, need {'.'.join(map(str, least))} or later"
                 " in the same major version")


def visual_studio(path):
    if path:
        return path
    where = Path(os.environ["ProgramFiles(x86)"]) / "Microsoft Visual Studio/Installer/vswhere.exe"
    if where.is_file():
        found = output([str(where), "-products", "*", "-version", "[18,19)", "-latest", "-property",
                        "installationPath"], None, None)
        if found:
            return Path(found)
    fail("Visual Studio 2026 Build Tools not found. Pass --vs")


def check_root(root, home=None):
    home = Path.home() if home is None else home
    if not root.is_absolute() or root.is_relative_to(home):
        fail("choose an absolute folder outside your home folder")
    if len(str(root)) > 40:
        fail("choose a shorter path. Some engine files have very long names")


def fetch(root, vs):
    check_root(root)
    src, brave = root / "src", root / "src/brave"
    if src.exists():
        fail(f"{src} already exists. Fetch into a new folder")
    env = environment(root, vs)
    check_tools(env)
    src.mkdir(parents=True)
    run([tool("git", env), "clone", "--depth", "1", "--branch", BRAVE_TAG, BRAVE_URL, brave], root, env)
    head = output(["git", "rev-parse", "HEAD"], brave, env)
    if head != BRAVE_COMMIT:
        fail(f"{BRAVE_TAG} is {head}, expected {BRAVE_COMMIT}")
    (brave / ".env").write_text(f"projects_depot_tools_revision={DEPOT_TOOLS_COMMIT}\n", encoding="utf-8", newline="\n")
    run([tool("pnpm", env), "install", "--frozen-lockfile", "--yes"], brave, env)
    run([tool("node", env), "build/commands/scripts/sync.ts", "--init", "--no-history",
         "--target_os=win", "--target_arch=x64"], brave, env)
    check_checkout(src, env)


def check_checkout(src, env):
    for path, commit in ((src, CHROMIUM_COMMIT), (src / "brave", BRAVE_COMMIT),
                         (src / "brave/vendor/depot_tools", DEPOT_TOOLS_COMMIT)):
        head = output(["git", "rev-parse", "HEAD"], path, env)
        if head != commit:
            fail(f"{path} is at {head}, expected {commit}")
    print("Pinned revisions checked", flush=True)


def build_arguments(out):
    generated = f'import("//out/{out.name}/args_generated.gni")'
    return f"{generated}\n{LEAN}\n"


def configure(out):
    """Add the lean preset where Brave's build script keeps it."""
    out.mkdir(parents=True, exist_ok=True)
    (out / "args.gn").write_text(build_arguments(out), encoding="utf-8", newline="\n")


def build(root, vs, kit, jobs, *, static=False):
    check_root(root)
    if jobs < 1:
        fail("--jobs must be positive")
    src = root / "src"
    env = environment(root, vs)
    check_tools(env)
    check_checkout(src, env)
    node, script = tool("node", env), "build/commands/scripts/build.ts"
    # Brave's Release configuration selects its official identity. Static
    # keeps Wayfinch's development profile and does not enable Brave updates.
    out = STATIC_OUT if static else OUT
    command = [node, script, "Static" if static else "Component", "-C", out]
    if static:
        command.append("--skip_signing")
    prepare = [sys.executable, "-B", Path(__file__).with_name("prepare.py"), src, "--kit", kit]
    # Brave copies its branding first. The hooks edit some of the same folders.
    run([*command, "--prepare_only"], src / "brave", env)
    run(prepare, None, env)
    configure(src / "out" / out)
    flags = GN + STATIC_GN if static else GN
    options = [part for value in flags for part in ("--gn", value)]
    run([*command, "--force_gn_gen", *options, "--target=wayfinch",
         "--ninja", f"j:{jobs}"], src / "brave", env)
    if " 0 file(s)" not in output([str(c) for c in [*prepare, "--check"]], None, env):
        fail("the build replaced some hooks. Do not stage this output")
    print(f"Built {src / 'out' / out}", flush=True)


# Compare ----------------------------------------------------------------------
def digest(data):
    return hashlib.sha256(data).hexdigest()


class Image:
    """The parts of an x64 PE file that a rebuild may change without changing its code."""

    def __init__(self, data):
        self.data = data
        pe, = struct.unpack_from("<I", data, 60)
        if data[:2] != b"MZ" or data[pe:pe + 4] != b"PE\0\0" or struct.unpack_from("<H", data, pe + 24)[0] != 0x20B:
            raise ValueError("not a 64-bit PE file")
        self.pe = pe
        count, optional = struct.unpack_from("<H", data, pe + 6)[0], struct.unpack_from("<H", data, pe + 20)[0]
        start = pe + 24 + optional
        self.sections = []
        for at in range(start, start + 40 * count, 40):
            name = data[at:at + 8].rstrip(b"\0").decode("ascii", "replace")
            size, address, raw_size, raw = struct.unpack_from("<IIII", data, at + 8)
            self.sections.append((name, size, address, raw_size, raw))

    def offset(self, address):
        for _, size, start, raw_size, raw in self.sections:
            if start <= address < start + max(size, raw_size):
                return address - start + raw
        raise ValueError("address outside the file")

    def directory(self, index):
        return struct.unpack_from("<II", self.data, self.pe + 24 + 112 + 8 * index)

    def normalized(self):
        """Blank link times, the checksum and debug identities."""
        data = bytearray(self.data)
        data[self.pe + 8:self.pe + 12] = data[self.pe + 88:self.pe + 92] = bytes(4)
        address, size = self.directory(6)
        if address:
            table = self.offset(address)
            for entry in range(table, table + size, 28):
                data[entry + 4:entry + 8] = bytes(4)
                kind, length, _, raw = struct.unpack_from("<IIII", self.data, entry + 12)
                if kind == 2 and self.data[raw:raw + 4] == b"RSDS":
                    data[raw + 4:raw + length] = bytes(length - 4)   # GUID, age and PDB name
                elif kind == 16:
                    data[raw:raw + length] = bytes(length)           # hash of the whole image
        address, _ = self.directory(14)
        if address:                                                  # .NET: the module version ID
            metadata = self.offset(struct.unpack_from("<I", self.data, self.offset(address) + 8)[0])
            stream = self.data.index(b"#GUID\0", metadata)
            guid = metadata + struct.unpack_from("<I", self.data, stream - 8)[0]
            data[guid:guid + 16] = bytes(16)
        return bytes(data)

    def section_bytes(self, normalized):
        return {name: normalized[raw:raw + raw_size] for name, _, _, raw_size, raw in self.sections}


def pak(data, *, include_aliases=True):
    """Read a version 5 pack, checking the whole table even when skipping aliases."""
    if len(data) < 12:
        raise ValueError("truncated data pack")
    number, encoding, resources, aliases = struct.unpack_from("<IB3xHH", data, 0)
    if number != 5 or encoding > 2:
        raise ValueError("unsupported data pack version or encoding")
    start = 12 + 6 * (resources + 1)
    payload = start + 4 * aliases
    if payload > len(data):
        raise ValueError("truncated data pack index")
    index = [struct.unpack_from("<HI", data, 12 + 6 * i) for i in range(resources + 1)]
    if index[0][1] != payload or index[-1] != (0, len(data)):
        raise ValueError("invalid data pack boundaries")
    for i, (key, at) in enumerate(index[:-1]):
        if not key or (i and key <= index[i - 1][0]) or at > index[i + 1][1]:
            raise ValueError("invalid data pack resource")
    result = {key: data[at:index[i + 1][1]] for i, (key, at) in enumerate(index[:-1])}
    last = 0
    for at in range(start, payload, 4):
        key, position = struct.unpack_from("<HH", data, at)
        if position >= resources or key <= last or key in result:
            raise ValueError("invalid data pack alias")
        if include_aliases:
            result[key] = result[index[position][0]]
        last = key
    return result


def explain(name, old, new):
    """Return (class, detail) for one file pair."""
    if old == new:
        return "identical", ""
    if name.endswith((".dll", ".exe")):
        a, b = Image(old), Image(new)
        left, right = a.normalized(), b.normalized()
        if left == right:
            return "build identity", "only link time, checksum or debug identity"
        one, two = a.section_bytes(left), b.section_bytes(right)
        changed = [f"{key} {len(one.get(key, b''))}->{len(two.get(key, b''))}" if
                   len(one.get(key, b"")) != len(two.get(key, b"")) else key
                   for key in dict.fromkeys([*one, *two]) if one.get(key) != two.get(key)]
        return "content", "sections " + ", ".join(changed or ["header only"])
    if name.endswith(".pak"):
        a, b = pak(old), pak(new)
        changed = sorted(key for key in a.keys() & b.keys() if a[key] != b[key])
        return "content", (f"resources changed {changed[:12]}{'...' if len(changed) > 12 else ''} ({len(changed)}), "
                           f"added {len(b.keys() - a.keys())}, removed {len(a.keys() - b.keys())}")
    return "content", f"{len(old)}->{len(new)} bytes"


class Runtime:
    """A staged browser folder, a kit, or the browser inside a Wayfinch.wfu."""

    def __init__(self, path):
        self.archive = zipfile.ZipFile(path) if path.is_file() else None
        if self.archive:
            self.names = {n[8:] for n in self.archive.namelist() if n.startswith("browser/")}
        else:
            self.root = path / "browser" if (path / "browser").is_dir() else path
            self.names = {p.relative_to(self.root).as_posix() for p in self.root.rglob("*") if p.is_file()}
            self.names = {n for n in self.names if not n.startswith("wayfinch-modules/")}
        if "chrome.dll" not in self.names:
            fail(f"no browser runtime in {path}")

    def read(self, name):
        return self.archive.read("browser/" + name) if self.archive else (self.root / name).read_bytes()


def compare(old, new):
    old, new = Runtime(old), Runtime(new)
    report = {"only_old": sorted(old.names - new.names), "only_new": sorted(new.names - old.names),
              "counts": {}, "files": {}}
    for name in sorted(old.names & new.names):
        left, right = old.read(name), new.read(name)
        kind, detail = explain(name, left, right)
        report["counts"][kind] = report["counts"].get(kind, 0) + 1
        if kind != "identical":
            report["files"][name] = {"class": kind, "detail": detail, "old": digest(left), "new": digest(right)}
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    one = commands.add_parser("fetch")
    one.add_argument("root", type=Path)
    one.add_argument("--vs", type=Path, help="Visual Studio 2026 folder")
    one = commands.add_parser("build")
    one.add_argument("root", type=Path)
    one.add_argument("--kit", type=Path, required=True, help="kit made by packages.py build")
    one.add_argument("--jobs", type=int, default=16)
    one.add_argument("--static", action="store_true",
                     help="optimized development build in out/WayfinchStatic, no publisher signing")
    one.add_argument("--vs", type=Path, help="Visual Studio 2026 folder")
    one = commands.add_parser("compare")
    one.add_argument("old", type=Path, help="browser folder, kit or Wayfinch.wfu")
    one.add_argument("new", type=Path)
    args = parser.parse_args()
    if args.command == "fetch":
        fetch(args.root, visual_studio(args.vs))
    elif args.command == "build":
        build(args.root, visual_studio(args.vs), args.kit.resolve(), args.jobs, static=args.static)
    else:
        print(json.dumps(compare(args.old, args.new), indent=1))


if __name__ == "__main__":
    main()

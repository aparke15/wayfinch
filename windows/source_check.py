# SPDX-License-Identifier: MPL-2.0
"""Rebuild Wayfinch from committed source and compare it to a portable test repository.

Run from a trusted Wayfinch checkout on the original Windows builder. This only
reads the pinned engine and the signed repository. It never starts the browser.
Keep the review folder local. It cannot authorize a release.
"""

import argparse
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys
import tempfile
import zipfile

import engine
import feature_delivery
import packages
import release_package
import static_runtime


def git(root, *args):
    # An inherited worktree or alternate index could point at a different checkout.
    env = {**os.environ, "GIT_NO_LAZY_FETCH": "1"}
    for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"):
        env.pop(name, None)
    return subprocess.check_output(["git", *args], cwd=root, env=env)


def archive_source(root, archive, source):
    """Archive HEAD only. Never copy a developer directory, configuration or build cache."""
    revision = git(root, "rev-parse", "--verify", "HEAD").decode("ascii").strip()
    if git(root, "status", "--porcelain", "--untracked-files=no"):
        raise ValueError("Commit tracked changes before comparing the source archive")
    tracked = set()
    for row in git(root, "ls-tree", "-r", "-z", revision).split(b"\0"):
        if not row:
            continue
        info, name = row.decode("utf-8").split("\t", 1)
        parts = PurePosixPath(name).parts
        if (info.split()[0] not in {"100644", "100755"} or ":" in name or "\\" in name
                or not parts or ".." in parts or name.startswith("/")
                or any(part.casefold() in {".git", "target", "profiles", ".env"}
                       or part.casefold().startswith(".env.") for part in parts)
                or name.casefold().endswith((".pem", ".pfx", ".key", ".p12", ".db", ".sqlite", ".dll", ".exe"))):
            raise ValueError("Unexpected source archive entry. Review the tracked files.")
        tracked.add(name)

    git(root, "archive", "--format=zip", "--output", str(archive.resolve()), revision)
    with zipfile.ZipFile(archive) as bundle:
        names = [item.filename for item in bundle.infolist() if not item.is_dir()]
        if (bundle.comment != revision.encode("ascii") or set(names) != tracked
                or len({name.casefold() for name in names}) != len(names)):
            raise ValueError("Source archive does not match the committed tree")
        # Use only checked member names. Reading to EOF also verifies each ZIP checksum.
        source.mkdir()
        bundle.extractall(source, members=names)
    return revision


def same_bytes(expected, actual, label):
    if not actual.is_file() or packages.digest(actual) != packages.digest(expected):
        raise ValueError(f"Source check failed for {label}")


def check_selection(staged, selected):
    pins = release_package._catalog((staged / "catalog.json").read_bytes())
    if set(pins) != {"base", *selected}:
        raise ValueError("Use --include with every feature offered by this repository for a full source check")
    return pins


def replay(source, staged, out, build, modules, destination):
    """All generators and Cargo inputs below come from the extracted commit."""
    env = {**os.environ, "CARGO_NET_OFFLINE": "true"}
    env.pop("PYTHONPATH", None)

    def run(script, *args):
        subprocess.run([sys.executable, "-B", source / "windows" / script, *args],
                       cwd=source, env=env, check=True)

    kit = source / "target" / "rebuild"
    run("packages.py", "--kit", kit, "build", "--portable-build", str(build), *modules)
    same_bytes(staged / "catalog.json", kit / "catalog.json", "feature catalog")
    same_bytes(staged / "browser/wayfinch.dll", kit / "wayfinch.dll", "base DLL")
    for name in modules:
        path = f"packages/{name}.dll"
        same_bytes(staged / path, kit / path, path)

    run("prepare.py", out.parents[1], "--kit", kit, "--check-staged")
    trace = destination / "engine_files_static.tsv"
    run("engine_files.py", staged / "browser", out, "--output", trace)
    same_bytes(source / "windows/engine_files_static.tsv", trace, "optimized engine trace")

    # Both folders are temporary. Reuse the authenticated runtime to regenerate
    # notices, without another copy and without writing into the engine output.
    (staged / "browser").rename(kit / "browser")
    notices = destination / "notices"
    run("distribution_notices.py", kit, notices, "--portable")
    if {path.name for path in notices.iterdir()} != {path.name for path in (staged / "notices").iterdir()}:
        raise ValueError("The rebuilt notice list differs from the signed package")
    for path in notices.iterdir():
        same_bytes(staged / "notices" / path.name, path, path.name)


def check(bundle, out, output, trust, selected):
    feature_delivery._destination(bundle, output)
    out = out.resolve()
    if not static_runtime.is_static_output(out) or len(out.parents) < 2:
        raise ValueError("Use the original optimized build output")
    src = out.parents[1]
    feature_delivery._destination(src, output)
    engine.check_checkout(src, os.environ)
    with tempfile.TemporaryDirectory(dir=output.resolve().parent) as temp:
        work = Path(temp)
        staged = work / "verified"
        description, _ = feature_delivery.verify_and_stage(bundle, staged, trust, selected)
        pins = check_selection(staged, selected)
        built = work / "review"
        built.mkdir()
        archive, source = built / "wayfinch-source.zip", work / "source"
        commit = archive_source(packages.ROOT, archive, source)
        # The catalog is compared byte for byte, including original feature order.
        replay(source, staged, out, description["build"], [name for name in pins if name != "base"], built)
        report = {
            "schema": 1, "status": "Portable development evidence only. Release not cleared.",
            "wayfinch": commit, "chromium": engine.CHROMIUM_COMMIT, "brave": engine.BRAVE_COMMIT,
            "depot_tools": engine.DEPOT_TOOLS_COMMIT, "build": description["build"],
            "root_sha256": trust, "core_archive_sha256": description["package"]["sha256"],
            "rebuilt_dll_sha256": pins,
            "checked": "Rebuilt Wayfinch DLLs, catalog, browser inputs, source map and notices. "
                       "Compared browser files to the existing engine output. The engine was not rebuilt.",
            "review_file_sha256": {path.relative_to(built).as_posix(): packages.digest(path)
                                   for path in built.rglob("*") if path.is_file()},
        }
        (built / "checks.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n",
                                           encoding="utf-8", newline="\n")
        built.rename(output)
        return report


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("bundle", type=Path, help="Complete signed portable test repository")
    parser.add_argument("out", type=Path, help="Matching src/out/WayfinchStatic")
    parser.add_argument("output", type=Path, help="New local review folder")
    parser.add_argument("--trust", required=True, help="Independent SHA-256 of the test root")
    parser.add_argument("--include", choices=packages.MODULES, nargs="+", default=[],
                        help="List every optional feature in this build")
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("Use the original Windows builder")
    try:
        result = check(args.bundle, args.out, args.output, args.trust, args.include)
    except (OSError, ValueError, zipfile.BadZipFile, subprocess.CalledProcessError) as exc:
        parser.error(str(exc))
    print(f"Matched portable build {result['build']} to Wayfinch {result['wayfinch']}. Read checks.json.")


if __name__ == "__main__":
    main()

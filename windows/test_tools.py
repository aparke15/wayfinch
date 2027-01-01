# SPDX-License-Identifier: MPL-2.0
"""Offline checks for the Windows kit and Brave hook preparation."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import packages
import prepare
import toolbar_art


class KitTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.kit = Path(temp.name)
        self.app = self.kit / "browser"
        self.app.mkdir()
        (self.kit / "packages").mkdir()
        self.source = self.kit / "packages/blocking.dll"
        self.source.write_bytes(b"package")
        self.installed = self.app / "wayfinch-modules/blocking.dll"
        for name in ("wayfinch.exe", "brave.exe", "chrome.exe", "chrome.dll", "chrome_elf.dll",
                     "wayfinch.dll", "1.2.3.manifest", "chrome.pdb"):
            (self.app / name).write_bytes(b"runtime")
        pins = {"base": packages.digest(self.app / "wayfinch.dll"),
                "blocking": packages.digest(self.source)}
        (self.kit / "catalog.json").write_text(json.dumps(pins), encoding="utf-8")

    @unittest.skipUnless(os.name == "nt", "The development launcher is a Windows batch file")
    def test_launcher_profiles_and_switches(self):
        # Exercise cmd's real argument expansion in a disposable tree. Echo
        # the command line in place of starting a browser or touching a profile.
        root = self.kit / "project with spaces"
        windows = root / "windows"
        windows.mkdir(parents=True)
        kit = root / "target/wayfinch-kit"
        (kit / "browser").mkdir(parents=True)
        (kit / "browser/wayfinch.exe").touch()
        (kit / "sample-profile/Default/Wayfinch").mkdir(parents=True)
        script = Path(__file__).with_name("launch.cmd").read_text(encoding="utf-8")
        start = 'start "Wayfinch development"'
        self.assertEqual(script.count(start), 1)
        (windows / "launch.cmd").write_text(script.replace(start, "echo"), encoding="utf-8")

        def run(*args):
            return subprocess.run(["cmd.exe", "/d", "/c", r".\launch.cmd", *args], cwd=windows,
                                  capture_output=True, text=True, encoding="oem", timeout=10,
                                  creationflags=subprocess.CREATE_NO_WINDOW)

        for arguments, profile, switch in [
            ([], "dev-profile", ""),
            (["settings"], "dev-profile", "--wayfinch-settings"),
            (["features"], "dev-profile", "--wayfinch-features"),
            (["private"], "dev-profile", "--incognito"),
            (["sample"], "sample-profile", "--wayfinch-features"),
        ]:
            with self.subTest(arguments=arguments):
                result = run(*arguments)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(r'\browser\wayfinch.exe" --user-data-dir="', result.stdout)
                self.assertIn(f'\\wayfinch-kit\\{profile}" --no-first-run ', result.stdout)
                self.assertNotIn("--disable-background-networking", result.stdout)
                self.assertNotIn("--disable-component-update", result.stdout)
                self.assertEqual(result.stdout.split("--no-default-browser-check")[-1].strip(), switch)
        self.assertEqual(run("unknown").returncode, 1)
        self.assertFalse((kit / "dev-profile").exists())

    def test_deploy_only_selected_and_stage_a_clean_runtime(self):
        packages.deploy(self.kit, self.app, ["blocking"])
        self.assertEqual(list(self.installed.parent.iterdir()), [self.installed])
        staged = self.kit / "staged"
        packages.stage_browser(self.app, staged)
        self.assertEqual({p.name for p in staged.iterdir()},
                         {"wayfinch.exe", "chrome.dll", "chrome_elf.dll", "wayfinch.dll", "1.2.3.manifest"})
        with self.assertRaises(FileExistsError):
            packages.stage_browser(self.app, staged)
        packages.deploy(self.kit, self.app, ["blocking"], remove=True)
        self.assertFalse(self.installed.exists())
        self.assertTrue(self.source.exists())

    def test_staging_rejects_upstream_only_build(self):
        (self.app / "wayfinch.exe").unlink()
        with self.assertRaisesRegex(ValueError, "wayfinch.exe"):
            packages.stage_browser(self.app, self.kit / "staged")
        self.assertFalse((self.kit / "staged").exists())

    def test_staging_rejects_stale_executable_before_creating_the_kit(self):
        (self.app / "chrome.exe").write_bytes(b"newer build")
        with self.assertRaisesRegex(ValueError, "Stale wayfinch.exe"):
            packages.stage_browser(self.app, self.kit / "staged")
        self.assertFalse((self.kit / "staged").exists())

    def test_failed_app_container_setup_copies_nothing_and_allows_retry(self):
        staged = self.kit / "staged"

        def fail(directory):
            self.assertEqual(directory, staged)
            self.assertEqual(list(directory.iterdir()), [])
            raise subprocess.CalledProcessError(1, "icacls")

        with patch.object(packages, "_configure_app_container", side_effect=fail):
            with self.assertRaisesRegex(ValueError, "AppContainer"):
                packages.stage_browser(self.app, staged)
        self.assertFalse(staged.exists())
        packages.stage_browser(self.app, staged)
        self.assertTrue((staged / "wayfinch.exe").is_file())

    @unittest.skipUnless(os.name == "nt", "Requires Windows file permissions")
    def test_app_container_read_and_execute_inherits_only_inside_the_runtime(self):
        def access(path):
            # /save writes SDDL, independent of the Windows display language.
            with tempfile.TemporaryDirectory() as temp:
                output = Path(temp) / "acl"
                tool = Path(os.environ["SystemRoot"]) / "System32" / "icacls.exe"
                subprocess.run([str(tool), str(path), "/save", str(output), "/L", "/Q"],
                               stdout=subprocess.DEVNULL, check=True, creationflags=subprocess.CREATE_NO_WINDOW)
                return output.read_text(encoding="utf-16-le").splitlines()[1]

        def check_grants(path, flags):
            # FILE_GENERIC_READ | FILE_GENERIC_EXECUTE, no write permissions.
            descriptor = access(path)
            for sid in packages.INSTALL_CAPABILITIES:
                self.assertEqual(descriptor.count(sid), 1)
                self.assertIn(f"(A;{flags};0x1200a9;;;{sid})", descriptor)
            for broad in ("S-1-15-2-1", "S-1-15-2-2"):
                self.assertNotIn(f";;;{broad})", descriptor)

        (self.app / "locales").mkdir()
        (self.app / "locales/en-US.pak").write_bytes(b"locale")
        profile = self.kit / "dev-profile"
        profile.mkdir()
        (profile / "sample").touch()
        siblings = [self.kit, profile, profile / "sample", self.source, self.app / "wayfinch.exe"]
        before = [access(path) for path in siblings]
        staged = self.kit / "new browser"
        packages.stage_browser(self.app, staged)
        check_grants(staged, "OICI")
        check_grants(staged / "locales", "OICIID")
        for name in ("wayfinch.exe", "chrome.dll", "chrome_elf.dll", "wayfinch.dll", "locales/en-US.pak"):
            check_grants(staged / name, "ID")
        self.assertEqual([access(path) for path in siblings], before)
        with patch.object(packages, "_configure_app_container") as configure:
            with self.assertRaises(FileExistsError):
                packages.stage_browser(self.app, staged)
            configure.assert_not_called()

    def test_unknown_or_altered_code_is_never_adopted_or_replaced(self):
        for name in ["../blocking", "recall", "unknown"]:
            with self.assertRaises(ValueError):
                packages.deploy(self.kit, self.app, [name])
        self.source.write_bytes(b"changed")
        with self.assertRaises(ValueError):
            packages.deploy(self.kit, self.app, ["blocking"])
        self.assertFalse(self.installed.exists())
        self.installed.write_bytes(b"unrelated")
        for remove in [True, False]:
            with self.assertRaises(ValueError):
                packages.deploy(self.kit, self.app, ["blocking"], remove)
            self.assertEqual(self.installed.read_bytes(), b"unrelated")

    def test_brave_hooks_are_idempotent_and_reject_ambiguous_anchors(self):
        for name, hooks in prepare.HOOKS.items():
            original = "\n".join(anchor for anchor, _ in hooks)
            if name == prepare.STARTUP:
                original += "\n" + prepare.BRAVE_WELCOME
            if name == prepare.CONFIG:
                original = "\n".join([prepare.PRIVATE_CONFIG, prepare.WELCOME_CONFIG, original])
            patched = prepare.integrate(name, original)
            self.assertEqual(prepare.integrate(name, patched), patched)
            for anchor, line in hooks:
                self.assertEqual(patched.count(line), 1)
                for bad in [original.replace(anchor, ""), original + "\n" + anchor]:
                    with self.assertRaises(ValueError):
                        prepare.integrate(name, bad)
        for name, deps in prepare.DEPS.items():
            patched = prepare.integrate(name, f"{deps} = [\n]\n")
            self.assertEqual(prepare.integrate(name, patched), patched)
            self.assertEqual(patched.count("//wayfinch:browser"), 1)
        anchor = "  deps += brave_ui_allow_circular_includes_from\n"
        patched = prepare.integrate(prepare.UI_BUILD, anchor)
        self.assertEqual(prepare.integrate(prepare.UI_BUILD, patched), patched)
        self.assertEqual(patched.count("//wayfinch:browser"), 1)
        self.assertEqual(patched.count("//wayfinch:toolbar"), 1)
        for ambiguous in ["", anchor * 2]:
            with self.assertRaises(ValueError):
                prepare.integrate(prepare.UI_BUILD, ambiguous)

    def test_tab_and_location_icon_dependencies_are_windows_only(self):
        for path, (anchor, deps) in prepare.WINDOW_DEPS.items():
            with self.subTest(path=path):
                patched = prepare.integrate(path, anchor)
                self.assertEqual(prepare.integrate(path, patched), patched)
                self.assertIn("if (is_win)", patched)
                for dep in ("browser", "toolbar"):
                    self.assertEqual(patched.count("//wayfinch:" + dep), int(dep in deps))
                for invalid in ["", anchor * 2, patched.replace(":" + deps[0], ":old"),
                                patched + 'deps += [ "//wayfinch:browser" ]']:
                    with self.assertRaises(ValueError):
                        prepare.integrate(path, invalid)

    def test_unknown_download_keeps_local_danger_without_changing_safe_results(self):
        name = prepare.DOWNLOAD_MANAGER
        self.assertIn(name, prepare.CHROMIUM_FILES)
        (anchor, hook), = prepare.HOOKS[name]
        rest = ("\n#if BUILDFLAG(IS_ANDROID)\n        check_apk();\n#endif\n"
                "      case safe_browsing::DownloadCheckResult::SAFE:\n        handle_safe();")
        clean = anchor + rest
        patched = prepare.integrate(name, clean)
        self.assertEqual(prepare.integrate(name, patched), patched)
        self.assertEqual(patched, anchor + "\n#if defined(_WIN32)\n" + hook + "\n#endif" + rest)
        self.assertIn("DownloadItemModel(item).GetDangerLevel() !=", hook)
        self.assertIn("DownloadFileType::NOT_DANGEROUS", hook)
        self.assertIn("DOWNLOAD_DANGER_TYPE_DANGEROUS_FILE", hook)
        self.assertTrue(hook.endswith("break;"))
        for invalid in (clean + clean, clean.replace("UNKNOWN", "SAFE"), patched.replace("break;", "")):
            with self.assertRaises(ValueError):
                prepare.integrate(name, invalid)

    def test_advanced_search_observes_only_built_features(self):
        path, pref = prepare.SEARCH_PAGE, prepare.DISCOVERY_PREF
        source = "    this.mirrorPrefs({\n" + pref + "\n    })"
        patched = prepare.integrate(path, source)
        self.assertIn('// <if expr="enable_web_discovery">\n' + pref + '\n      // </if>', patched)
        self.assertEqual(prepare.integrate(path, patched), patched)
        for invalid in ["", source + source]:
            with self.assertRaises(ValueError):
                prepare.integrate(path, invalid)

    def test_upgrade_preserves_the_features_launcher(self):
        include, switch = prepare.HOOKS[prepare.STARTUP]
        old = (include[0] + "\n" + prepare.BRAVE_WELCOME + "\n" +
               switch[0] + "\n#if defined(_WIN32)\n" +
               prepare.FEATURES_SWITCH + "\n#endif")
        new = prepare.integrate(prepare.STARTUP, old)
        self.assertEqual(new.count('HasSwitch("wayfinch-features")'), 1)
        self.assertEqual(new.count('HasSwitch("wayfinch-settings")'), 1)
        self.assertIn("#if !defined(_WIN32)\n" + prepare.BRAVE_WELCOME + "\n#endif", new)
        self.assertEqual(new, prepare.integrate(prepare.STARTUP, new))
        for source in [old.replace(prepare.BRAVE_WELCOME, ""), old + prepare.BRAVE_WELCOME]:
            with self.assertRaisesRegex(ValueError, "first run"):
                prepare.integrate(prepare.STARTUP, source)

    def test_upgrade_leaves_special_profiles_to_the_browser(self):
        for name in (prepare.FACTORY, prepare.STARTUP, prepare.TOOLBAR):
            hooks = prepare.HOOKS[name]
            source = "\n".join(anchor for anchor, _ in hooks)
            if name == prepare.STARTUP:
                source += "\n" + prepare.BRAVE_WELCOME
            current = prepare.integrate(name, source)
            check = "wayfinch::IsUserProfile(profile)"
            self.assertIn(check, current)
            prior = ("profile && " if name == prepare.STARTUP else "") + "profile->IsRegularProfile()"
            old = current.replace(check, prior)
            if name != prepare.FACTORY:
                old = old.replace('\n#include "wayfinch/hooks.h"', "")
            self.assertEqual(prepare.integrate(name, old), current)
            if name == prepare.STARTUP:
                features = old.replace(hooks[-1][1].replace(check, prior),
                                       prepare.FEATURES_SWITCH.replace(check, prior))
                self.assertEqual(prepare.integrate(name, features), current)

    def test_upgrade_preserves_a_single_tab_mark_hook(self):
        hooks = prepare.HOOKS[prepare.TAB_DATA]
        clean = "\n".join(anchor for anchor, _ in hooks)
        current = prepare.integrate(prepare.TAB_DATA, clean)
        old = current.replace(hooks[-1][1], prepare.REGULAR_TAB_MARK)
        self.assertNotEqual(current, old)
        self.assertEqual(prepare.integrate(prepare.TAB_DATA, old), current)
        self.assertEqual(current.count("wayfinch::TabMark("), 1)
        with self.assertRaisesRegex(ValueError, "existing Wayfinch"):
            prepare.integrate(prepare.TAB_DATA, old.replace("IsRegularProfile()", "IsGuestSession()"))

    def test_upgrade_adds_private_contrast_without_the_regular_palette(self):
        hooks = prepare.HOOKS[prepare.WIDGET]
        clean = "\n".join(anchor for anchor, _ in hooks)
        current = prepare.integrate(prepare.WIDGET, clean)
        old = current.replace(hooks[-1][1], prepare.REGULAR_WINDOW_THEME)
        self.assertNotEqual(current, old)
        self.assertEqual(prepare.integrate(prepare.WIDGET, old), current)
        self.assertEqual(current.count("wayfinch::ApplyWindowTheme("), 1)
        private, regular = current.split("if (theme_supplier_) {")[1].split("} else {")
        self.assertIn("wayfinch::ApplyPrivateContrast(key);", private)
        self.assertNotIn("GetProfile", private)
        self.assertIn("wayfinch::ApplyWindowTheme(", regular)
        with self.assertRaisesRegex(ValueError, "existing Wayfinch"):
            prepare.integrate(prepare.WIDGET, old.replace("!theme_supplier_", "theme_supplier_"))

    def test_private_and_welcome_configs_precede_our_new_tab_wrapper(self):
        hooks = "\n".join(anchor for anchor, _ in prepare.HOOKS[prepare.CONFIG])
        configs = [prepare.PRIVATE_CONFIG, prepare.WELCOME_CONFIG]
        for config, other in [configs, configs[::-1]]:
            original = other + "\n" + hooks
            for source in [original, original + "\n" + config, (config + "\n") * 2 + original]:
                with self.subTest(config=config), self.assertRaisesRegex(ValueError, "page registration"):
                    prepare.integrate(prepare.CONFIG, source)

    def test_window_alternatives_preserve_upstream_and_reject_drift(self):
        self.assertIn(prepare.BOOKMARK_BAR, prepare.CHROMIUM_FILES)
        self.assertNotIn(prepare.SEARCH_PROVIDER, prepare.CHROMIUM_FILES)
        for name, (original, alternative) in prepare.WINDOW_ALTERNATIVES.items():
            with self.subTest(name=name):
                clean = "before\n" + original + "\nafter"
                patch = prepare.integrate(name, clean)
                self.assertEqual(patch, "before\n#if defined(_WIN32)  // Wayfinch\n" +
                                 alternative + "\n#else\n" + original + "\n#endif\nafter")
                self.assertEqual(patch, prepare.integrate(name, patch))
                for invalid in ["", clean + "\n" + original, clean + "\n" + alternative,
                                patch.replace(alternative, "  // edited"),
                                patch.replace(original, "  // changed"), patch + "\n" + alternative]:
                    with self.assertRaises(ValueError):
                        prepare.integrate(name, invalid)

    def test_wasm_remap_is_idempotent_and_detects_upstream_changes(self):
        clean = "def main():\n" + prepare.WASM_COMMAND + "\n    return cmd\n"
        patched = prepare.integrate(prepare.WASM_BUILD, clean)
        compile(patched, prepare.WASM_BUILD, "exec")
        self.assertEqual(patched.replace("\n" + prepare.WASM_REMAP, ""), clean)
        self.assertEqual(prepare.integrate(prepare.WASM_BUILD, patched), patched)
        for text in ("", clean * 2, patched.replace("=/src", "=/edited"),
                     clean + "\n" + prepare.WASM_REMAP, clean + "\n# --remap-path-prefix"):
            with self.assertRaises(ValueError):
                prepare.integrate(prepare.WASM_BUILD, text)

    def test_network_sandbox_is_a_windows_product_default(self):
        name = prepare.FIELD_TRIALS
        self.assertIn(name, prepare.CHROMIUM_FILES)
        (include, _), (function, enable) = prepare.HOOKS[name]
        # Upstream also includes the sandbox features, but only on Android.
        clean = (include + "\n#if BUILDFLAG(IS_ANDROID)\n"
                 '#include "sandbox/policy/features.h"\n#endif\n' + function +
                 "\n#if BUILDFLAG(IS_ANDROID)\n  feature_overrides.EnableFeature(kOther);\n#endif\n"
                 "  }();\n}\n")
        staged = prepare.integrate(name, clean)
        self.assertEqual(prepare.integrate(name, staged), staged)
        restored = staged
        for _, block in prepare.HOOKS[name]:
            guarded = f"\n#if defined(_WIN32)\n{block}\n#endif"
            self.assertEqual(restored.count(guarded), 1)
            restored = restored.replace(guarded, "")
        self.assertEqual(restored, clean)
        # Register a default through the feature list. Do not add switches or
        # replace the policy, platform and launch failure checks.
        self.assertIn(function + "\n#if defined(_WIN32)\n" + enable, staged)
        self.assertEqual(staged.count("kNetworkServiceSandbox"), 1)
        self.assertNotIn("CommandLine", enable)
        # A tree with only one half of the hook is completed, not duplicated.
        half = staged.replace(f"\n#if defined(_WIN32)\n{enable}\n#endif", "")
        self.assertEqual(prepare.integrate(name, half), staged)
        for invalid in [
            clean.replace("  [&]() -> void {\n", ""),
            clean.replace("::RegisterFeatureOverrides(", "::RegisterOverrides("),
            staged.replace("EnableFeature(\n", "DisableFeature(\n"),
            staged.replace("#if defined(_WIN32)\n  //", "#if 1\n  //"),
            staged + "\n" + enable,
        ]:
            with self.subTest(source=invalid), self.assertRaises(ValueError):
                prepare.integrate(name, invalid)
        for state in ("Enable", "Disable"):
            upstream = f"  feature_overrides.{state}Feature(sandbox::policy::features::kNetworkServiceSandbox);\n"
            for source in (clean, staged):
                with self.assertRaisesRegex(ValueError, "network sandbox default"):
                    prepare.integrate(name, source.replace("  }();\n", upstream + "  }();\n"))

    def test_missing_archive_icon_only_changes_its_color(self):
        original, alternative = prepare.WINDOW_ALTERNATIVES[prepare.ARCHIVE_ICON]
        code = "\n".join(line for line in alternative.splitlines() if not line.startswith("  //"))
        self.assertEqual(code, original.replace("kColorToolbarButtonIcon", "kColorOmniboxActionIcon"))
        # The view already recolors the other states. Leave them and the badge.
        rest = ("            color_provider.GetColor(kColorToolbarButtonIcon)));\n"
                "      color_provider.GetColor(kColorWaybackMachineURLNotAvailable));")
        patched = prepare.integrate(prepare.ARCHIVE_ICON, original + "\n" + rest)
        self.assertTrue(patched.endswith("\n#endif\n" + rest))

    def test_window_preferences_only_change_registered_defaults(self):
        for name in (prepare.PREFS, prepare.LOCAL_STATE, prepare.SIDEBAR):
            hooks = prepare.HOOKS[name]
            source = "\n".join(anchor for anchor, _ in hooks)
            patched = prepare.integrate(name, source)
            for anchor, line in hooks:
                if "wayfinch" in line.lower():
                    continue
                with self.subTest(name=name, line=line):
                    if not line.startswith("#include"):
                        self.assertTrue(line.startswith("  registry->SetDefaultPrefValue("))
                    self.assertIn(anchor + "\n#if defined(_WIN32)\n" + line + "\n#endif", patched)
                    for invalid in [patched.replace(line, "  // changed"), patched + "\n" + line]:
                        with self.assertRaises(ValueError):
                            prepare.integrate(name, invalid)

    def test_outdated_or_duplicated_hooks_are_rejected(self):
        clean = "\n".join(anchor for anchor, _ in prepare.HOOKS[prepare.TOOLBAR])
        staged = prepare.integrate(prepare.TOOLBAR, clean)
        _, (anchor, block) = prepare.HOOKS[prepare.TOOLBAR]
        call = "AddChildViewAt(std::move(finch), *GetIndexOf(app_menu_button_))"
        collapsible = block.replace(call, f"SetBraveButtonFlexBehavior({call})")
        self.assertNotEqual(collapsible, block)
        guarded = f"\n#if defined(_WIN32)\n{block}\n#endif"
        for invalid in [
            staged.replace(block, collapsible),
            clean.replace(anchor, f"{anchor}\n{collapsible}"),
            staged + "\n" + collapsible,
            staged + guarded,
            staged.replace(anchor + guarded, guarded + "\n" + anchor),
            staged + '\n#include "wayfinch/toolbar_button.h"',
        ]:
            with self.subTest(source=invalid), self.assertRaisesRegex(ValueError, "existing Wayfinch"):
                prepare.integrate(prepare.TOOLBAR, invalid)

    def test_replay_compares_hooks_and_browser_inputs_without_rewriting_them(self):
        def stage_copy(root):
            root.mkdir()
            (root / "generated.h").write_bytes(b"current")
        folder = self.kit / "wayfinch"
        stage_copy(folder)
        with patch.object(prepare, "prepare", return_value=0) as check, patch.object(prepare, "stage", stage_copy):
            prepare.check_staged(self.kit)
            check.assert_called_once_with(self.kit, True)
            generated = folder / "generated.h"
            generated.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "generated.h"):
                prepare.check_staged(self.kit)
            self.assertEqual(generated.read_bytes(), b"changed")
            check.return_value = 1
            with self.assertRaisesRegex(ValueError, "hooks differ"):
                prepare.check_staged(self.kit)

    def test_stage_does_not_adopt_existing_source_or_copy_optional_packages(self):
        with self.assertRaises(ValueError):
            prepare.stage(self.app)
        for name in ["wayfinch.dll", "wayfinch.dll.lib", "package_hashes.h"]:
            (self.kit / name).write_bytes(b"fixture")
        output = self.kit / "wayfinch"
        with patch.object(prepare, "KIT", self.kit):
            prepare.stage(output)
            prepare.stage(output)
        self.assertEqual([p.name for p in output.glob("*.dll")], ["wayfinch.dll"])
        # The renderer shares chrome.dll but must never import the Rust core.
        self.assertNotIn("wayfinch.dll.lib", (output / "BUILD.gn").read_text(encoding="utf-8"))
        pins = (output / "package_hashes.h").read_text(encoding="utf-8")
        self.assertEqual(pins.count("kBaseHash[]"), 1)
        self.assertIn(hashlib.sha256(b"fixture").hexdigest(), pins)
        self.assertIn("kBaseBytes = 7;", pins)
        self.assertEqual((self.kit / "package_hashes.h").read_bytes(), b"fixture")
        preset = (output / "lean.gni").read_text(encoding="utf-8")
        self.assertIn("use_on_device_model_service = false", preset)
        self.assertIn("enable_brave_stats_updater = false", preset)
        self.assertIn("generate_about_credits = true", preset)
        resources = (output / "resources.h").read_text(encoding="utf-8")
        features, home = resources.split("inline constexpr Resource kHomeResources")
        home, settings = home.split("inline constexpr Resource kSettingsResources")
        settings, private = settings.split("inline constexpr Resource kPrivateResources")
        private, artwork = private.split("inline constexpr Resource kArtwork")
        self.assertIn("wayfinchInspect", features)
        self.assertIn("wayfinchHome", home)
        self.assertIn("wayfinchSettings", settings)
        self.assertIn("wayfinchPrivateNavigate", private)
        for page in [home, settings, features, artwork]:
            self.assertNotIn("wayfinchPrivateNavigate", page)
        self.assertNotIn("wayfinchHome", private)
        self.assertNotIn("wayfinchAppearance", private)
        self.assertNotIn("wayfinchOpenSettings", private)
        self.assertNotIn("wayfinchFeatures", private)
        self.assertNotIn("wayfinchSearchSettings", private)
        self.assertNotIn("wayfinchSearchChoices", private)
        self.assertNotIn("wayfinchSetSearchEngine", private)
        for page in [home, settings, private, artwork]:
            self.assertNotIn("wayfinchInspect", page)
            self.assertNotIn("wayfinchStartRecording", page)
            self.assertNotIn("wayfinchChange'", page)
        for page in [features, home, private, artwork]:
            self.assertNotIn("wayfinchSet'", page)
        self.assertNotIn("wayfinchHome", settings)
        self.assertNotIn("wayfinchHome", features)
        self.assertEqual(artwork.count('/lockup-dark.svg", R"WF('), 8)
        colors = (output / "toolbar_colors.h").read_text(encoding="utf-8")
        self.assertEqual(colors, toolbar_art.generate())
        self.assertEqual(colors.count('  {"'), 8)
        for palette in json.loads((packages.ROOT / "brand/Colors.json").read_text(encoding="utf-8")):
            self.assertIn(f'  {{"{palette}",', colors)
            self.assertIn(f'"{palette.lower()}/mark.svg"', artwork)
        self.assertNotIn("extract.js", resources)
        self.assertFalse((output / "extract.js").exists())
        self.assertTrue((output / "wayfinch.ico").is_file())


@unittest.skipUnless(os.name == "nt", "The kit builds on Windows only")
class BuildTests(unittest.TestCase):
    DLLS = {"base": b"base", "blocking": b"blocking code", "recall": b"recall library code"}

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.kit = self.root / "kit"
        self.packages = self.kit / "packages"
        for mock in (patch.object(packages, "ROOT", self.root),
                     patch.object(packages.subprocess, "run", self.fake_cargo)):
            mock.start()
            self.addCleanup(mock.stop)

    def fake_cargo(self, args, *, cwd, check, env):
        """Accept only the expected command, then write the DLL it would produce."""
        self.assertIn("CARGO_ENCODED_RUSTFLAGS", env)
        base = ["cargo", "build", "--locked", "--release", "-p", "wayfinch-ffi",
                "--no-default-features", "--target-dir", str(self.root / "target")]
        self.assertEqual((args[:len(base)], cwd, check), (base, self.root, True))
        extra = args[len(base):]
        name = extra[1] if extra else "base"
        self.assertEqual(extra, [] if name == "base" else ["--features", name])
        self.built.append(name)
        output = self.root / "target/release"
        output.mkdir(parents=True, exist_ok=True)
        (output / "wayfinch.dll").write_bytes(self.DLLS[name])
        (output / "wayfinch.dll.lib").write_bytes(b"lib " + self.DLLS[name])

    def build(self, *selected):
        """Build, then check the invocations, base files, catalog and header."""
        self.built = []
        packages.build(self.kit, selected)
        self.assertEqual(self.built, [*selected, "base"])
        self.assertEqual((self.kit / "wayfinch.dll").read_bytes(), b"base")
        self.assertEqual((self.kit / "wayfinch.dll.lib").read_bytes(), b"lib base")
        pins = {name: hashlib.sha256(self.DLLS[name]).hexdigest() for name in self.built}
        self.assertEqual(json.loads((self.kit / "catalog.json").read_text("utf-8")), pins)
        header = (self.kit / "package_hashes.h").read_text("utf-8").splitlines()
        expected = []
        for name, title in (("blocking", "Blocking"), ("recall", "Recall")):
            size = len(self.DLLS[name]) if name in selected else 0
            expected += [f'inline constexpr char k{title}Hash[] = "{pins.get(name, "")}";',
                         f"inline constexpr int k{title}Bytes = {size};"]
        self.assertEqual(header[2:], expected)

    def package_files(self):
        return {p.name: p.read_bytes() for p in self.packages.glob("*")}

    def snapshot(self):
        return {p.relative_to(self.kit): p.read_bytes()
                for p in self.kit.rglob("*") if p.is_file()}

    def test_failed_cargo_run_preserves_the_previous_kit(self):
        self.build("blocking", "recall")
        original = self.snapshot()

        def fail_on_base(args, **kwargs):
            if "--features" not in args:
                raise subprocess.CalledProcessError(1, args)
            self.fake_cargo(args, **kwargs)

        with patch.dict(self.DLLS, blocking=b"changed"), \
                patch.object(packages.subprocess, "run", fail_on_base), \
                self.assertRaises(subprocess.CalledProcessError):
            packages.build(self.kit, ["blocking"])
        self.assertEqual(self.snapshot(), original)

    def test_failed_publish_restores_previous_files_and_removes_new_ones(self):
        self.build("blocking")
        original = self.snapshot()
        replace = Path.replace

        def fail_on_catalog(source, destination):
            if destination == self.kit / "catalog.json":
                raise PermissionError("locked")
            return replace(source, destination)

        with patch.object(Path, "replace", fail_on_catalog), self.assertRaises(PermissionError):
            packages.build(self.kit, ["recall"])
        self.assertEqual(self.snapshot(), original)

    def test_build_refuses_to_overwrite_unknown_package(self):
        self.build("blocking", "recall")
        (self.packages / "recall.dll").write_bytes(b"modified")
        original = self.snapshot()
        with self.assertRaisesRegex(ValueError, "unrecognized"):
            packages.build(self.kit, ["recall"])
        self.assertEqual(self.snapshot(), original)

    def test_each_selection_is_built_separately_and_pinned(self):
        for selected in [(), ("blocking",), ("recall",), ("blocking", "recall")]:
            with self.subTest(selected=selected):
                self.kit = self.root / "-".join(("kit", *selected))
                self.packages = self.kit / "packages"
                self.build(*selected)
                self.assertEqual(self.package_files(),
                                 {f"{name}.dll": self.DLLS[name] for name in selected})

    def test_smaller_rebuilds_leave_no_known_binaries(self):
        for selected in [("blocking", "recall"), ("recall",), ()]:
            self.build(*selected)
            self.assertEqual(self.package_files(),
                             {f"{name}.dll": self.DLLS[name] for name in selected})

    def test_smaller_rebuild_keeps_modified_and_unrecognized_files(self):
        self.build("blocking", "recall")
        kept = {"recall.dll": b"modified", "other.dll": b"unrecognized"}
        for name, data in kept.items():
            (self.packages / name).write_bytes(data)
        self.build()
        self.assertEqual(self.package_files(), kept)
        # With no earlier pin, even a file at a known package path is unrecognized.
        (self.packages / "blocking.dll").write_bytes(self.DLLS["blocking"])
        self.build()
        self.assertEqual(self.package_files(), kept | {"blocking.dll": self.DLLS["blocking"]})

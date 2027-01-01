# SPDX-License-Identifier: MPL-2.0
"""Stage Wayfinch in a prepared Brave checkout before its normal Windows build."""

import argparse
import json
from pathlib import Path
import shutil
import tempfile

import default_browser_identity
import identity
import product_strings
import profile_paths
import shell_identity
import stability_identity
import toolbar_art
import version_identity
from packages import KIT, ROOT, digest

CLIENT = "browser/brave_content_browser_client.cc"
CONFIG = "chromium_src/chrome/browser/ui/webui/chrome_web_ui_configs.cc"
STARTUP = "browser/ui/startup/brave_startup_tab_provider_impl.cc"
FACTORY = "browser/ui/webui/brave_web_ui_controller_factory.cc"
PREFS = "browser/brave_profile_prefs.cc"
LOCAL_STATE = "browser/brave_local_state_prefs.cc"
NTP_COUNTER = "browser/ntp_background/view_counter_service_factory.cc"
VARIATIONS = "components/variations/command_line_utils.cc"
SIDEBAR = "browser/ui/sidebar/sidebar_service_factory.cc"
SEARCH_PROVIDER = "browser/search_engines/normal_window_search_engine_provider_service.cc"
BOOKMARK_BAR = "chrome/browser/ui/bookmarks/bookmark_bar_controller.cc"
TOOLBAR = "browser/ui/views/toolbar/brave_toolbar_view.cc"
WIDGET = "browser/ui/views/frame/brave_browser_widget.cc"
TAB_DATA = "chromium_src/chrome/browser/ui/tabs/tab_data.cc"
TAB_STYLE = "chromium_src/chrome/browser/ui/views/tabs/common/horizontal_tab_style_views.cc"
ACTIONS = "browser/ui/views/brave_actions/brave_actions_container.cc"
ARCHIVE_ICON = "browser/ui/views/page_action/wayback_machine_page_action_controller.cc"
LOCATION_VIEW = "chrome/browser/ui/views/location_bar/location_icon_view.cc"
FIELD_TRIALS = "chrome/browser/chrome_browser_field_trials.cc"
DOWNLOAD_MANAGER = "chrome/browser/download/chrome_download_manager_delegate.cc"
CHROMIUM_FILES = {LOCATION_VIEW, BOOKMARK_BAR, FIELD_TRIALS, DOWNLOAD_MANAGER}
WASM_BUILD = "build/rust/cargo_build_wasm.py"
WASM_COMMAND = "    env, cmd = gn_run_rsp.read_response_file(args.response_file)"
# The WebAssembly build uses its own Cargo invocation and vendored sources.
# GN runs the action in src/out/<configuration>. Compute the prefix there so
# the checked-out sources never need to contain the builder's absolute path.
WASM_REMAP = """    if sys.platform == 'win32':  # Wayfinch
        prefix = os.path.abspath('../..')
        flags = json.dumps([f'--remap-path-prefix={prefix}=/src'])
        cmd.extend(['--config', 'target.wasm32-unknown-unknown.rustflags=' + flags])"""
LOCATION_BUILD = "chrome/browser/ui/views/location_bar/BUILD.gn"
TAB_BUILD = "chrome/browser/ui/tabs/BUILD.gn"
STYLE_BUILD = "chrome/browser/ui/views/tabs/common/BUILD.gn"
ACTIONS_BUILD = "brave/browser/ui/views/brave_actions/BUILD.gn"
WINDOW_DEPS = {
    LOCATION_BUILD: ('      "zoom_bubble_view.cc",\n    ]\n',
                     ("browser", "toolbar")),
    TAB_BUILD: ('        "//chrome/browser/ui/search_promotion",\n      ]\n    }\n',
                ("toolbar",)),
    STYLE_BUILD: ('      "//chromeos/ash/experiences/system_web_apps/types",\n    ]\n  }\n',
                  ("toolbar",)),
    ACTIONS_BUILD: ('    "//chrome/browser/ui/views/toolbar",\n  ]\n', ("browser",)),
}
SEARCH_PAGE = "browser/resources/settings/brave_search_engines_page/brave_search_engines_page.ts"
DISCOVERY_PREF = "      'brave.web_discovery_enabled': 'webDiscoveryEnabledPref_',"
UI_BUILD = "browser/ui/BUILD.gn"
BRAVE_WELCOME = ('  if (first_run::IsChromeFirstRun()) {\n'
                 '    tabs.emplace_back(GURL(kWelcomeURL));\n'
                 '  }')
PRIVATE_CONFIG = '  map.AddWebUIConfig(std::make_unique<BravePrivateNewTabUIConfig>());'
WELCOME_CONFIG = '  map.AddWebUIConfig(std::make_unique<BraveWelcomePageUIConfig>());'
FEATURES_SWITCH = (
    '  if (tabs.empty() && wayfinch::IsUserProfile(profile) &&\n'
    '      command_line.HasSwitch("wayfinch-features")) {\n'
    '    tabs.emplace_back(GURL("chrome://wayfinch/"));\n'
    '  }'
)
# Earlier staged trees used a regular-only tab icon. Upgrade that exact hook.
REGULAR_TAB_MARK = (
    "    if (bwi && bwi->GetProfile()->IsRegularProfile() &&\n"
    "        (url.host() == chrome::kChromeUINewTabHost ||\n"
    '         url.host() == "wayfinch" || url.host() == "wayfinch-settings") &&\n'
    "        !IsChromeURLOverridden(url, bwi->GetProfile())) {\n"
    "      data.favicon = wayfinch::TabMark(*bwi->GetProfile());\n"
    "      data.is_monochrome_favicon = false;\n"
    "      data.should_themify_favicon = false;\n"
    "      return data;\n"
    "    }"
)
# Earlier staged trees skipped private windows here. Upgrade that exact hook.
REGULAR_WINDOW_THEME = (
    "  if (!theme_supplier_ &&\n"
    "      view_->browser()->GetType() == BrowserWindowInterface::Type::TYPE_NORMAL) {\n"
    "    wayfinch::ApplyWindowTheme(*this, *view_->browser()->GetProfile(), key);\n"
    "  }"
)
# These are alternatives to upstream code, not additional actions. Keep the
# original in each block for other platforms and to detect upstream changes.
WINDOW_ALTERNATIVES = {
    NTP_COUNTER: (
        "bool ViewCounterServiceFactory::ServiceIsCreatedWithBrowserContext() const {\n"
        "  return true;\n}",
        "bool ViewCounterServiceFactory::ServiceIsCreatedWithBrowserContext() const {\n"
        "  // Wayfinch new tabs use bundled artwork. Only start the upstream\n"
        "  // counter and image updater if their page actually requests them.\n"
        "  return false;\n}"),
    BOOKMARK_BAR: (
        "  const bool has_bookmarks = bookmark_model && true;",
        "  // Only show an automatic new-tab bar for saved content.\n"
        "  const bool has_bookmarks =\n"
        "      bookmark_model && bookmark_model->loaded() &&\n"
        "      (bookmark_model->HasBookmarks() ||\n"
        "       bookmark_model->HasUserCreatedBookmarksOrFolders());"),
    SEARCH_PROVIDER: (
        "  brave::UpdateDefaultSearchSuggestionsPrefs(*g_browser_process->local_state(),\n"
        "                                             *profile_->GetPrefs());",
        "  // Keep the registered off default in every region. A user or policy\n"
        "  // can still enable suggestions without affecting the search engine."),
    ARCHIVE_ICON: (
        "  const gfx::IconDescription icon_description(\n"
        "      kLeoCalendarTimeIcon,\n"
        "      GetLayoutConstant(LayoutConstant::kLocationBarTrailingIconSize),\n"
        "      color_provider.GetColor(kColorToolbarButtonIcon));",
        "  // The address field recolors this icon in its other states, but draws a\n"
        "  // badged image as is. Use the same color so it stays readable there.\n"
        "  const gfx::IconDescription icon_description(\n"
        "      kLeoCalendarTimeIcon,\n"
        "      GetLayoutConstant(LayoutConstant::kLocationBarTrailingIconSize),\n"
        "      color_provider.GetColor(kColorOmniboxActionIcon));"),
}
HOOKS = {
    DOWNLOAD_MANAGER: [
        ("    switch (result) {\n"
         "      case safe_browsing::DownloadCheckResult::UNKNOWN:",
         "        // Wayfinch keeps the local file warning when the service has no\n"
         "        // verdict. The target determiner already handled trusted gestures.\n"
         "        if (DownloadItemModel(item).GetDangerLevel() !=\n"
         "            DownloadFileType::NOT_DANGEROUS) {\n"
         "          danger_type = download::DOWNLOAD_DANGER_TYPE_DANGEROUS_FILE;\n"
         "        }\n"
         "        break;"),
    ],
    FIELD_TRIALS: [
        ('#include "chrome/browser/chrome_browser_field_trials.h"',
         '// For the Wayfinch network sandbox default.\n'
         '#include "sandbox/policy/features.h"'),
        ("void ChromeBrowserFieldTrials::RegisterFeatureOverrides(\n"
         "    base::FeatureList* feature_list) {\n"
         "  [&]() -> void {\n"
         "  variations::FeatureOverrides feature_overrides(*feature_list);",
         "  // Wayfinch runs the network service in its AppContainer by default. The\n"
         "  // first registration wins, so explicit feature switches keep precedence.\n"
         "  // Enterprise policy and platform support are still checked at launch.\n"
         "  feature_overrides.EnableFeature(\n"
         "      sandbox::policy::features::kNetworkServiceSandbox);"),
    ],
    VARIATIONS: [
        ("void AppendBraveCommandLineOptions(base::CommandLine& command_line) {",
         "  // Use Chromium's development default for field trials. Leave explicit\n"
         "  // developer switches and the independent component updater alone.\n"
         "  if (!command_line.HasSwitch(switches::kVariationsPR) &&\n"
         "      !command_line.HasSwitch(variations::switches::kVariationsServerURL)) {\n"
         "    return;\n"
         "  }"),
    ],
    CLIENT: [
        ('#include "brave/browser/brave_content_browser_client.h"',
         '#include "wayfinch/hooks.h"'),
        ("    scoped_refptr<base::SequencedTaskRunner> navigation_response_task_runner,\n"
         "    bool is_for_network_service) {",
         "  wayfinch::MaybeFilter(browser_context, isolation_info, factory_builder);"),
    ],
    CONFIG: [
        ('#include "chrome/browser/ui/webui/chrome_web_ui_configs.h"',
         '#include "wayfinch/hooks.h"'),
        ("  map.AddWebUIConfig(std::make_unique<BraveAdblockUIConfig>());",
         "  wayfinch::RegisterPages(map);"),
    ],
    STARTUP: [
        ('#include "chrome/browser/first_run/first_run.h"',
         '#include "chrome/browser/profiles/profile.h"\n'
         '#include "wayfinch/hooks.h"'),
        ("  StartupTabs tabs = StartupTabProviderImpl::GetCommandLineTabs(\n"
         "      command_line, cur_dir, profile);",
         FEATURES_SWITCH + '\n'
         '  if (tabs.empty() && wayfinch::IsUserProfile(profile) &&\n'
         '      command_line.HasSwitch("wayfinch-settings")) {\n'
         '    tabs.emplace_back(GURL("chrome://wayfinch-settings/"));\n'
         '  }'),
    ],
    FACTORY: [
        ('#include "brave/browser/ui/webui/brave_web_ui_controller_factory.h"',
         '#include "wayfinch/hooks.h"'),
        ("  } else if (host == chrome::kChromeUINewTabHost) {",
         "    if (wayfinch::IsUserProfile(profile)) {\n"
         "      return wayfinch::CreateNewTab(web_ui);\n"
         "    }"),
    ],
    PREFS: [
        ('#include "brave/browser/brave_profile_prefs.h"', '#include "wayfinch/hooks.h"'),
        ('void RegisterProfilePrefs(user_prefs::PrefRegistrySyncable* registry) {',
         '  registry->RegisterBooleanPref(wayfinch::kShowFeaturesButton, false);'),
        ('  registry->RegisterBooleanPref(kLocationBarIsWide, false);',
         '  registry->RegisterBooleanPref(wayfinch::kWindowColors, true);'),
        ('  registry->RegisterBooleanPref(kShowSidePanelButton,\n'
         '                                !BUILDFLAG(IS_BRAVE_ORIGIN_BRANDED));',
         '  registry->SetDefaultPrefValue(kShowSidePanelButton, base::Value(false));'),
    ],
    LOCAL_STATE: [
        ('#include "brave/components/p3a/p3a_service.h"',
         '#include "brave/components/p3a/pref_names.h"'),
        ('  registry->RegisterBooleanPref(kStatsReportingEnabled, true);',
         '  registry->SetDefaultPrefValue(kStatsReportingEnabled, base::Value(false));'),
        ('  brave_shields::RegisterShieldsP3ALocalPrefs(registry);',
         '  registry->SetDefaultPrefValue(p3a::kP3AEnabled, base::Value(false));'),
    ],
    SIDEBAR: [
        ('#include "base/no_destructor.h"', '#include "base/values.h"'),
        ('  SidebarService::RegisterProfilePrefs(\n'
         '      registry, GetDefaultShowSidebarOption(chrome::GetChannel()));',
         '  registry->SetDefaultPrefValue(\n'
         '      kSidebarShowOption,\n'
         '      base::Value(static_cast<int>(SidebarService::ShowSidebarOption::kShowNever)));'),
    ],
    TAB_DATA: [
        ('#include "chrome/browser/ui/tabs/tab_data.h"', '#include "wayfinch/toolbar_theme.h"'),
        ("  if (url.SchemeIs(content::kChromeUIScheme)) {",
         "    if (bwi) {\n"
         "      auto mark = wayfinch::TabMark(*bwi->GetProfile(), url.host());\n"
         "      if (!mark.IsEmpty() && !IsChromeURLOverridden(url, bwi->GetProfile())) {\n"
         "        data.favicon = mark;\n"
         "        data.is_monochrome_favicon = false;\n"
         "        data.should_themify_favicon = false;\n"
         "        return data;\n"
         "      }\n"
         "    }"),
    ],
    TAB_STYLE: [
        ('#include "chrome/browser/ui/views/tabs/common/horizontal_tab_style_views.h"',
         '#include "wayfinch/toolbar_theme.h"'),
        ('  const bool should_paint_tab_accent = brave_tab->ShouldPaintTabAccent();',
         '  if (tab()->IsActive() && !should_paint_tab_accent && !IsSplitTab(tab()) &&\n'
         '      !tab()->group().has_value()) {\n'
         '    wayfinch::PaintActiveTab(tab()->GetWidget(), *canvas,\n'
         '        GetPath(TabStyle::PathType::kBorder, 1, /*flags=*/{}).getBounds(),\n'
         '        ShouldShowVerticalTabs(), tab()->GetMirrored());\n'
         '  }'),
    ],
    ACTIONS: [
        ('#include "brave/browser/ui/views/brave_actions/brave_actions_container.h"',
         '#include "chrome/browser/ui/tabs/tab_strip_model.h"\n'
         '#include "wayfinch/hooks.h"'),
        ("void BraveActionsContainer::UpdateVisibility() {",
         "  if (shields_action_btn_ && browser_window_interface_->GetType() ==\n"
         "          BrowserWindowInterface::Type::TYPE_NORMAL) {\n"
         "    auto* tabs = browser_window_interface_->GetTabStripModel();\n"
         "    shields_action_btn_->SetVisible(\n"
         "        !tabs || !wayfinch::OwnsDocument(tabs->GetActiveWebContents()));\n"
         "  }"),
    ],
    LOCATION_VIEW: [
        ('#include "chrome/browser/ui/views/location_bar/location_icon_view.h"',
         '#include "wayfinch/hooks.h"\n'
         '#include "wayfinch/toolbar_theme.h"'),
        ("std::u16string LocationIconView::GetText() const {",
         "  if (!delegate_->IsEditingOrEmpty() &&\n"
         "      wayfinch::OwnsLocation(delegate_->GetWebContents(),\n"
         "                            delegate_->GetLocationBarModel()->GetURL()) &&\n"
         "      GetSecurityLevel() == security_state::NONE) {\n"
         '    return u"Wayfinch";\n'
         "  }"),
        ("                     icon_fetch_weak_ptr_factory_.GetWeakPtr()));",
         "  if (icon.IsVectorIcon() && GetWidget() && !delegate_->IsEditingOrEmpty() &&\n"
         "      (icon.GetVectorIcon().vector_icon() == &omnibox::kChromeProductIcon ||\n"
         "       icon.GetVectorIcon().vector_icon() == &omnibox::kProductChromeRefreshOldIcon) &&\n"
         "      wayfinch::OwnsLocation(delegate_->GetWebContents(),\n"
         "                            delegate_->GetLocationBarModel()->GetURL()) &&\n"
         "      GetSecurityLevel() == security_state::NONE) {\n"
         "    icon = wayfinch::LocationMark(*GetWidget(), icon.GetVectorIcon().icon_size());\n"
         "  }"),
    ],
    WIDGET: [
        ('#include "brave/browser/ui/views/frame/brave_browser_widget.h"',
         '#include "wayfinch/toolbar_theme.h"'),
        ("      key.scheme_variant = ui::ColorProviderKey::SchemeVariant::kDarker;\n"
         "    }\n"
         "  }",
         "  if (view_->browser()->GetType() == BrowserWindowInterface::Type::TYPE_NORMAL) {\n"
         "    if (theme_supplier_) {\n"
         "      // Private, guest and Tor windows never use the regular palette.\n"
         "      wayfinch::ApplyPrivateContrast(key);\n"
         "    } else {\n"
         "      wayfinch::ApplyWindowTheme(*this, *view_->browser()->GetProfile(), key);\n"
         "    }\n"
         "  }"),
    ],
    TOOLBAR: [
        ('#include "brave/browser/ui/views/toolbar/brave_toolbar_view.h"',
         '#include "wayfinch/toolbar_button.h"\n'
         '#include "wayfinch/hooks.h"'),
        ('  // Make sure that avatar button is located right before the app menu.',
         '  if (wayfinch::IsUserProfile(profile)) {\n'
         '    auto [shortcut, finch] = wayfinch::CreateToolbarButtons(browser());\n'
         '    SetBraveButtonFlexBehavior(\n'
         '        AddChildViewAt(std::move(shortcut), *GetIndexOf(app_menu_button_)));\n'
         '    // The finch carries the recording indicator even at minimum width.\n'
         '    AddChildViewAt(std::move(finch), *GetIndexOf(app_menu_button_));\n'
         '  }'),
    ],
}
DEPS = {
    "browser/sources.gni": "brave_chrome_browser_deps",
    "browser/ui/webui/sources.gni": "brave_browser_ui_webui_configs_deps",
}


def upgrade_hook(source, hook, previous):
    # Replace only whole, unmodified hooks in their original locations.
    anchor, current = hook
    prefix = f"{anchor}\n#if defined(_WIN32)\n"
    return source.replace(prefix + previous + "\n#endif", prefix + current + "\n#endif")


def integrate(name, source):
    if name == WASM_BUILD:
        patched = f"{WASM_COMMAND}\n{WASM_REMAP}"
        remaining = source.replace(patched, "")
        if (source.count(WASM_COMMAND) != 1 or "wayfinch" in remaining.lower()
                or "--remap-path-prefix" in remaining or "target.wasm32-unknown-unknown.rustflags" in remaining):
            raise ValueError(f"Review upstream WebAssembly build in {name}")
        return source if patched in source else source.replace(WASM_COMMAND, patched)
    if name in WINDOW_ALTERNATIVES:
        original, alternative = WINDOW_ALTERNATIVES[name]
        marker = "#if defined(_WIN32)  // Wayfinch"
        guarded = f"{marker}\n{alternative}\n#else\n{original}\n#endif"
        remaining = source.replace(guarded, "")
        if source.count(original) != 1 or "wayfinch" in remaining.lower() or alternative in remaining:
            raise ValueError(f"Review upstream behavior in {name}")
        return source if guarded in source else source.replace(original, guarded)
    if name in WINDOW_DEPS:
        anchor, deps = WINDOW_DEPS[name]
        if source.count(anchor) != 1:
            raise ValueError(f"Review upstream window dependencies in {name}")
        last = anchor.splitlines()[-1]
        indent = last[:len(last) - len(last.lstrip())]
        targets = ", ".join(f'"//wayfinch:{dep}"' for dep in deps)
        block = (f'\n{indent}if (is_win) {{\n'
                 f'{indent}  deps += [ {targets} ]\n'
                 f'{indent}}}\n')
        if "//wayfinch:" in source.replace(anchor + block, ""):
            raise ValueError(f"Review existing Wayfinch dependencies in {name}")
        return source if anchor + block in source else source.replace(anchor, anchor + block)
    if name == SEARCH_PAGE:
        # The upstream template and pref registration use this build flag.
        # The observer also needs it when Web Discovery is compiled out.
        if source.count(DISCOVERY_PREF) != 1:
            raise ValueError(f"Review upstream Web Discovery observer in {name}")
        guarded = ('      // <if expr="enable_web_discovery">\n' + DISCOVERY_PREF +
                   '\n      // </if>')
        return source if guarded in source else source.replace(DISCOVERY_PREF, guarded)
    if name == UI_BUILD:
        anchor = "  deps += brave_ui_allow_circular_includes_from\n"
        if source.count(anchor) != 1:
            raise ValueError(f"Review upstream UI dependencies in {name}")
        for target in ("browser", "toolbar"):
            block = f'\n  if (is_win) {{\n    deps += [ "//wayfinch:{target}" ]\n  }}\n'
            if block not in source:
                source = source.replace(anchor, anchor + block)
        return source
    if name in DEPS:
        deps = DEPS[name]
        if source.count(f"{deps} = [\n") != 1:
            raise ValueError(f"Review upstream dependency list in {name}")
        block = f'\nif (is_win) {{\n  {deps} += [ "//wayfinch:browser" ]\n}}\n'
        return source if block in source else source + block
    if name == STARTUP:
        # Keep distribution tabs. Our welcome lives in an ordinary new tab
        # and must never take over the user's startup destination.
        guarded = "#if !defined(_WIN32)\n" + BRAVE_WELCOME + "\n#endif"
        if source.count(BRAVE_WELCOME) != 1:
            raise ValueError(f"Review upstream first run in {name}")
        if guarded not in source:
            source = source.replace(BRAVE_WELCOME, guarded)
        # Upgrade a tree staged before the Settings switch was added.
        source = upgrade_hook(source, HOOKS[STARTUP][-1], FEATURES_SWITCH)
    if name == TAB_DATA:
        source = upgrade_hook(source, HOOKS[TAB_DATA][-1], REGULAR_TAB_MARK)
    if name == WIDGET:
        source = upgrade_hook(source, HOOKS[WIDGET][-1], REGULAR_WINDOW_THEME)
    if name in (STARTUP, FACTORY, TOOLBAR):
        # Earlier trees checked IsRegularProfile directly, which includes
        # some browser-owned profiles. Keep the startup and UI checks aligned.
        include, call = HOOKS[name]
        if name != FACTORY:
            source = upgrade_hook(source, include, include[1].splitlines()[0])
        prior = ("profile && " if name == STARTUP else "") + "profile->IsRegularProfile()"
        source = upgrade_hook(source, call, call[1].replace("wayfinch::IsUserProfile(profile)", prior))
        if name == STARTUP:
            source = upgrade_hook(source, call, FEATURES_SWITCH.replace("wayfinch::IsUserProfile(profile)", prior))
    if name == CONFIG:
        # RegisterPages wraps both configs after Brave registers them.
        register = HOOKS[CONFIG][-1][0]
        for config in [PRIVATE_CONFIG, WELCOME_CONFIG]:
            if source.count(config) != 1 or source.find(config) > source.find(register):
                raise ValueError(f"Review upstream page registration in {name}")
    remaining = source
    for anchor, line in HOOKS[name]:
        if source.count(anchor) != 1:
            raise ValueError(f"Review upstream hook in {name} near {anchor}")
        prefix = f"{anchor}\n#if defined(_WIN32)"
        replacement = f"{prefix}\n{line}\n#endif"
        # Preference defaults and upstream includes have no Wayfinch symbol.
        # Reject a changed guard body or a duplicate even for these hooks.
        remaining = remaining.replace(replacement, "")
        if prefix in remaining or line in remaining:
            raise ValueError(f"Unexpected existing Wayfinch hook in {name}")
        if replacement not in source:
            source = source.replace(anchor, replacement)
    # Anything left is an outdated, edited or duplicated hook. Adding the current
    # one beside it would run both, so stop for a review instead.
    if "wayfinch" in remaining.lower():
        raise ValueError(f"Unexpected existing Wayfinch hook in {name}")
    # The first registration wins. Never compete with an upstream decision.
    if name == FIELD_TRIALS and "kNetworkServiceSandbox" in remaining:
        raise ValueError(f"Review upstream network sandbox default in {name}")
    return source


def literal(file):
    data = file.read_text(encoding="utf-8")
    if ')WF"' in data:
        raise ValueError(f"Raw string delimiter in {file}")
    return f'R"WF({data})WF"'


def resources():
    # Each trusted origin serves only its own document and scripts. Artwork
    # is a closed set of build inputs, never an arbitrary profile path.
    lines = ["// Generated by windows/prepare.py", "#pragma once", "#include <string_view>",
             "namespace wayfinch {",
             "struct Resource { std::string_view path; const char* data; };"]
    brand = ROOT / "brand"
    artwork = {"palettes.css": ROOT / "windows" / "palettes.css"}
    for palette in json.loads((brand / "Colors.json").read_text(encoding="utf-8")):
        folder, = brand.glob(f"??-{palette}")
        for asset in ("mark.svg", "mark-dark.svg", "lockup.svg", "lockup-dark.svg"):
            artwork[f"{palette.lower()}/{asset}"] = folder / asset
    for name, folder, stem in (("Features", "ui", "modules"), ("Home", "new_tab", "new-tab"),
                               ("Settings", "settings", "settings"), ("Private", "private_tab", "private-tab")):
        ui = ROOT / "windows" / folder
        files = {"": ui / "index.html", stem + ".js": ui / (stem + ".js"),
                 stem + ".css": ui / (stem + ".css")}
        if name == "Features":
            files["blocking.js"] = ui / "blocking.js"
            files["import.js"] = ui / "import.js"
        lines.append(f"inline constexpr Resource k{name}Resources[] = {{")
        for path, file in files.items():
            lines.append(f'  {{"{path}", {literal(file)}}},')
        lines.append("};")
    lines.append("inline constexpr Resource kArtwork[] = {")
    for path, file in artwork.items():
        lines.append(f'  {{"{path}", {literal(file)}}},')
    lines.extend(["};", "}  // namespace wayfinch"])
    return "\n".join(lines) + "\n"


def stage(destination):
    if destination.exists() and not (destination / ".wayfinch-generated").is_file():
        raise ValueError(f"Refusing to overwrite an unrelated directory at {destination}")
    destination.mkdir(exist_ok=True, parents=True)
    (destination / ".wayfinch-generated").touch()
    for file in (ROOT / "windows" / "browser").iterdir():
        if file.is_file():
            shutil.copyfile(file, destination / file.name)
    core = destination / "wayfinch.dll"
    shutil.copyfile(KIT / core.name, core)
    # Pin the exact browser-only core alongside the optional packages. Keep
    # the kit's original header intact for offline package verification.
    pins = (KIT / "package_hashes.h").read_text(encoding="utf-8")
    (destination / "package_hashes.h").write_text(
        f"{pins.rstrip()}\n"
        f'inline constexpr char kBaseHash[] = "{digest(core)}";\n'
        f"inline constexpr int kBaseBytes = {core.stat().st_size};\n",
        encoding="utf-8", newline="\n")
    shutil.copyfile(ROOT / "bindings/include/wayfinch.h", destination / "wayfinch.h")
    (destination / "resources.h").write_text(resources(), encoding="utf-8", newline="\n")
    (destination / "toolbar_colors.h").write_text(toolbar_art.generate(), encoding="utf-8",
                                                   newline="\n")


def prepare(src, check):
    changes = {}
    for name in [*HOOKS, *WINDOW_ALTERNATIVES, *DEPS, UI_BUILD, *WINDOW_DEPS, SEARCH_PAGE, WASM_BUILD]:
        path = (src if name in WINDOW_DEPS or name in CHROMIUM_FILES else src / "brave") / name
        original = path.read_text(encoding="utf-8")
        updated = integrate(name, original)
        if updated != original:
            changes[path] = updated
    changes.update(default_browser_identity.changes(src))
    changes.update(identity.changes(src))
    changes.update(identity.icon_changes(src))
    changes.update(product_strings.changes(src))
    changes.update(profile_paths.changes(src))
    changes.update(shell_identity.changes(src))
    changes.update(stability_identity.changes(src))
    changes.update(version_identity.changes(src))
    if not check:
        stage(src / "wayfinch")
        for path, data in changes.items():
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(data, encoding="utf-8", newline="\n")
    count = len(DEPS) + 1 + len(WINDOW_DEPS)
    print(f"Validated profile, WebUI, toolbar, tabs, address, menu, product, downloads, default browser and clean exit backup hooks and {count} dependency lists. "
          f"{len(changes)} file(s) {'would change' if check else 'changed'}.")
    return len(changes)


def check_staged(src):
    """Compare the current hooks and regenerated browser inputs without writing to the engine."""
    if prepare(src, True):
        raise ValueError("The engine hooks differ from the source being checked")
    with tempfile.TemporaryDirectory() as folder:
        generated = Path(folder) / "wayfinch"
        stage(generated)
        inputs = sorted(generated.iterdir())
        for path in inputs:
            original = src / "wayfinch" / path.name
            if not original.is_file() or digest(path) != digest(original):
                raise ValueError(f"Different generated browser input: {path.name}")
        print(f"Matched {len(inputs)} generated browser inputs.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("src", type=Path, help="Chromium src directory containing brave/")
    checks = parser.add_mutually_exclusive_group()
    checks.add_argument("--check", action="store_true", help="Validate anchors without writing")
    checks.add_argument("--check-staged", action="store_true", help="Compare the hooks and generated browser inputs")
    parser.add_argument("--kit", type=Path, default=KIT, help="Directory of this offline build")
    args = parser.parse_args()
    KIT = args.kit
    if args.check_staged:
        check_staged(args.src)
    else:
        prepare(args.src, args.check)

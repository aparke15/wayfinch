// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/page.h"

#include <memory>
#include <string>
#include <string_view>
#include <utility>

#include "base/callback_list.h"
#include "base/feature_list.h"
#include "base/functional/bind.h"
#include "base/location.h"
#include "base/memory/scoped_refptr.h"
#include "base/memory/weak_ptr.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "base/values.h"
#include "brave/browser/ui/tabs/public/vertical_tab_controller.h"
#include "brave/components/constants/pref_names.h"
#include "brave/components/p3a/pref_names.h"
#include "brave/components/sidebar/browser/pref_names.h"
#include "brave/components/sidebar/browser/sidebar_service.h"
#include "brave/components/version_info/version_info.h"
#include "chrome/browser/browser_process.h"
#include "chrome/browser/prefs/session_startup_pref.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/common/pref_names.h"
#include "components/bookmarks/common/bookmark_bar_visibility_state.h"
#include "components/bookmarks/common/bookmark_pref_names.h"
#include "components/omnibox/browser/omnibox_pref_names.h"
#include "components/policy/core/common/policy_pref_names.h"
#include "components/prefs/pref_change_registrar.h"
#include "components/prefs/pref_service.h"
#include "components/resources/generate_about_credits.h"
#include "components/search/ntp_features.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_message_handler.h"
#include "ui/base/page_transition_types.h"
#include "url/gurl.h"
#include "wayfinch/distribution.h"
#include "wayfinch/hooks.h"
#include "wayfinch/permission_settings.h"
#include "wayfinch/profile.h"
#include "wayfinch/search_settings.h"

namespace wayfinch {
namespace {

// The renderer receives control names, never arbitrary profile prefs or URLs.
constexpr struct {
  std::string_view key;
  const char* pref;
} kSwitches[] = {
    {"home", prefs::kShowHomeButton},
    {"bookmarkButton", kShowBookmarksButton},
    {"sidebarButton", kShowSidePanelButton},
    {"wideAddress", kLocationBarIsWide},
    {"featuresButton", kShowFeaturesButton},
    {"windowColors", kWindowColors},
    {"askDownload", prefs::kPromptForDownload},
    {"searchSuggestions", prefs::kSearchSuggestEnabled},
    {"fullUrls", omnibox::kPreventUrlElisionsInOmnibox},
    {"tabSearch", prefs::kTabSearchPinnedToTabstrip},
    {"verticalTabs", prefs::kBraveVerticalTabsEnabled},
};

constexpr struct {
  std::string_view key;
  const char* url;
} kDestinations[] = {
    {"features", kFeaturesURL},
    {"newtab", "chrome://newtab/"},
    {"search", "chrome://settings/search"},
    {"privateSearch", "chrome://settings/search/privateSearch"},
    {"startup", "chrome://settings/getStarted"},
    {"downloads", "chrome://settings/downloads"},
    {"privacy", "chrome://settings/privacy"},
    {"permissions", "chrome://settings/content"},
    {"security", "chrome://settings/security"},
    {"clearData", "chrome://settings/clearBrowserData"},
    {"advanced", "chrome://settings/"},
    {"components", "chrome://components/"},
#if BUILDFLAG(GENERATE_ABOUT_CREDITS)
    {"credits", "chrome://credits/"},
#endif
};

// These start the installed Setup. They are names, not addresses, and take no
// other input.
constexpr struct {
  std::string_view key;
  SetupAction action;
} kSetupActions[] = {
    {"maintenance", SetupAction::kManage},
    {"defaultApps", SetupAction::kDefaults},
};

using Bar = bookmarks::BookmarkBarVisibilityState;
using bookmarks::prefs::kBookmarkBarVisibilityState;
using bookmarks::prefs::kShowBookmarkBar;
constexpr struct {
  const char* key;
  Bar state;
} kBarChoices[] = {
    {"always", Bar::kAlwaysShow},
    {"newtab", Bar::kOnlyShowOnNtp},
    {"never", Bar::kAlwaysHide},
};
using Sidebar = sidebar::SidebarService::ShowSidebarOption;
constexpr struct {
  const char* key;
  Sidebar state;
} kSidebarChoices[] = {
    {"always", Sidebar::kShowAlways},
    {"hover", Sidebar::kShowOnMouseOver},
    {"never", Sidebar::kShowNever},
};

const char* SidebarChoice(int value) {
  for (const auto& [key, choice] : kSidebarChoices) {
    if (value == static_cast<int>(choice)) {
      return key;
    }
  }
  return nullptr;
}

bool HasBarChoices() {
  return base::FeatureList::IsEnabled(
      ntp_features::kNtpSimplificationBookmarkBar);
}

bool CanEditBar(const PrefService& prefs) {
  return prefs.IsUserModifiablePreference(kShowBookmarkBar) &&
         (!HasBarChoices() ||
          prefs.IsUserModifiablePreference(kBookmarkBarVisibilityState));
}

// Support depends on the window type, features and command line, so ask the
// window that currently holds the settings tab.
bool SupportsVerticalTabs(content::WebContents* contents) {
  auto* tab = tabs::TabInterface::MaybeGetFromContents(contents);
  auto* controller =
      tab ? VerticalTabController::From(tab->GetBrowserWindowInterface())
          : nullptr;
  return controller && controller->SupportsBraveVerticalTabs();
}

bool CanEditSwitch(const PrefService& service,
                   std::string_view pref,
                   bool vertical_tabs) {
  return service.IsUserModifiablePreference(pref) &&
         (pref != prefs::kBraveVerticalTabsEnabled || vertical_tabs) &&
         (pref != kShowBookmarksButton ||
          service.GetBoolean(bookmarks::prefs::kEditBookmarksEnabled)) &&
         (pref != prefs::kPromptForDownload ||
          !service.IsManagedPreference(prefs::kDownloadDefaultDirectory));
}

const char* Startup(const PrefService& service) {
  switch (service.GetInteger(prefs::kRestoreOnStartup)) {
    case SessionStartupPref::kPrefValueLast:
      return "restore";
    case SessionStartupPref::kPrefValueNewTab:
      return "newtab";
    default:
      // Both custom modes belong to the upstream startup-pages editor.
      return "custom";
  }
}

base::DictValue ReadSettings(const PrefService& service,
                             bool vertical_tabs,
                             const Distribution& distribution) {
  base::DictValue state;
  // Report the engine the running browser was built with. The executable's
  // Windows product version combines the two projects' version numbers.
  auto build =
      base::DictValue()
          .Set("credits", static_cast<bool>(BUILDFLAG(GENERATE_ABOUT_CREDITS)))
          .Set("brave", version_info::constants::kBraveBrowserVersion)
          .Set("chromium", version_info::constants::kBraveChromiumVersion)
          .Set("installed", distribution.installed)
          .Set("registered", distribution.registered);
  if (!distribution.version.empty()) {
    build.Set("version", distribution.version);
  }
  state.Set("build", std::move(build));
  for (const auto& [key, pref] : kSwitches) {
    const bool unavailable =
        pref == std::string_view(prefs::kBraveVerticalTabsEnabled) &&
        !vertical_tabs;
    const bool visible =
        !unavailable &&
        (pref != std::string_view(kShowBookmarksButton) ||
         service.GetBoolean(bookmarks::prefs::kEditBookmarksEnabled));
    auto item =
        base::DictValue()
            .Set("value", visible && service.GetBoolean(pref))
            .Set("editable", CanEditSwitch(service, pref, vertical_tabs));
    if (unavailable) {
      item.Set("unavailable", true);
    }
    state.Set(key, std::move(item));
  }
  const char* side =
      SidebarChoice(service.GetInteger(sidebar::kSidebarShowOption));
  if (!side) {
    // The service treats the retired show-on-click option as the profile
    // default.
    side = SidebarChoice(
        service.GetDefaultPrefValue(sidebar::kSidebarShowOption)->GetInt());
  }
  if (side) {
    state.Set("sidebar",
              base::DictValue()
                  .Set("value", side)
                  .Set("editable", service.IsUserModifiablePreference(
                                       sidebar::kSidebarShowOption)));
  }
  auto visibility = service.GetBoolean(kShowBookmarkBar) ? Bar::kAlwaysShow
                                                         : Bar::kOnlyShowOnNtp;
  if (HasBarChoices()) {
    visibility =
        static_cast<Bar>(service.GetInteger(kBookmarkBarVisibilityState));
  }
  for (const auto& [key, choice] : kBarChoices) {
    if (choice == visibility) {
      state.Set("bookmarks", base::DictValue()
                                 .Set("value", key)
                                 .Set("editable", CanEditBar(service))
                                 .Set("canHide", HasBarChoices()));
    }
  }
  state.Set("startup", base::DictValue()
                           .Set("value", Startup(service))
                           .Set("editable", service.IsUserModifiablePreference(
                                                prefs::kRestoreOnStartup)));
  return state;
}

// These two preferences are in Local State and are shared by all profiles.
// Only opt-outs belong here. Opting in requires the engine's own disclosure.
constexpr struct {
  std::string_view key;
  const char* pref;
} kReporting[] = {
    {"analytics", p3a::kP3AEnabled},
    {"usage", kStatsReportingEnabled},
};

bool WriteSetting(PrefService& service,
                  PrefService* local,
                  SearchSettings& search,
                  PermissionSettings& permissions,
                  content::WebUI* ui,
                  const base::ListValue& args,
                  base::DictValue& appearance) {
  if (args.size() != 2 || !args[0].is_string()) {
    return false;
  }
  appearance = AppearanceChange(args);
  if (!appearance.empty()) {
    return true;
  }
  const auto& key = args[0].GetString();
  for (const auto& [name, pref] : kReporting) {
    if (key == name) {
      if (!local || !args[1].is_bool() || args[1].GetBool() ||
          !local->IsUserModifiablePreference(pref) || !local->GetBoolean(pref)) {
        return false;
      }
      local->SetBoolean(pref, false);
      return true;
    }
  }
  for (const auto& [name, pref] : kSwitches) {
    if (key == name && args[1].is_bool() &&
        CanEditSwitch(service, pref,
                      SupportsVerticalTabs(ui->GetWebContents()))) {
      service.SetBoolean(pref, args[1].GetBool());
      return true;
    }
  }
  if (!args[1].is_string()) {
    return false;
  }
  const auto& value = args[1].GetString();
  if (key == "searchEngine") {
    return search.Choose(value);
  }
  if (key == "privateSearchEngine") {
    return AllowsPrivateWindows(ui) && search.ChoosePrivate(value);
  }
  if (key == "sidebar" &&
      service.IsUserModifiablePreference(sidebar::kSidebarShowOption)) {
    for (const auto& [name, choice] : kSidebarChoices) {
      if (value == name) {
        service.SetInteger(sidebar::kSidebarShowOption,
                           static_cast<int>(choice));
        return true;
      }
    }
    return false;
  }
  if (key == "bookmarks" && CanEditBar(service)) {
    for (const auto& [name, choice] : kBarChoices) {
      if (value == name) {
        if (HasBarChoices()) {
          service.SetInteger(kBookmarkBarVisibilityState,
                             static_cast<int>(choice));
        } else if (choice != Bar::kAlwaysHide) {
          service.SetBoolean(kShowBookmarkBar, choice == Bar::kAlwaysShow);
        } else {
          return false;
        }
        return true;
      }
    }
  }
  if (key == "startup" && (value == "newtab" || value == "restore") &&
      service.IsUserModifiablePreference(prefs::kRestoreOnStartup) &&
      std::string_view(Startup(service)) != "custom") {
    // Changing only the type preserves the profile's list of startup URLs.
    service.SetInteger(prefs::kRestoreOnStartup,
                       value == "restore"
                           ? SessionStartupPref::kPrefValueLast
                           : SessionStartupPref::kPrefValueNewTab);
    return true;
  }
  return permissions.Choose(key, value);
}

class SettingsHandler : public content::WebUIMessageHandler {
 public:
  void RegisterMessages() override {
    web_ui()->RegisterMessageCallback(
        "wayfinchSettings",
        base::BindRepeating(&SettingsHandler::Read, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchSet",
        base::BindRepeating(&SettingsHandler::Set, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchOpen",
        base::BindRepeating(&SettingsHandler::Open, base::Unretained(this)));
  }

 private:
  void OnJavascriptDisallowed() override {
    changes_ = {};
    prefs_.Reset();
    reporting_.Reset();
    permissions_.Reset();
    search_.Reset();
    weak_factory_.InvalidateWeakPtrs();
  }

  void Changed() {
    if (IsJavascriptAllowed() &&
        TrustedProfile(web_ui(), kSettingsHost, false)) {
      CallJavascriptFunction("wayfinchChanged");
    }
  }

  void Read(const base::ListValue& args) {
    auto profile = TrustedProfile(web_ui(), kSettingsHost, false);
    if (!profile || !args.empty()) {
      return;
    }
    AllowJavascript();
    if (!changes_) {
      auto* owner = ::Profile::FromWebUI(web_ui());
      auto changed = base::BindRepeating(&SettingsHandler::Changed,
                                         weak_factory_.GetWeakPtr());
      changes_ = profile->ObserveChanges(changed);
      prefs_.Init(owner->GetPrefs());
      for (const auto& item : kSwitches) {
        prefs_.Add(item.pref, changed);
      }
      prefs_.AddMultiple(
          {prefs::kRestoreOnStartup, prefs::kDownloadDefaultDirectory,
           kShowBookmarkBar, kBookmarkBarVisibilityState,
           bookmarks::prefs::kEditBookmarksEnabled, sidebar::kSidebarShowOption,
           policy::policy_prefs::kIncognitoModeAvailability},
          changed);
      if (auto* local = g_browser_process->local_state()) {
        reporting_.Init(local);
        for (const auto& item : kReporting) {
          reporting_.Add(item.pref, changed);
        }
      }
      search_.Observe(owner, changed);
      permissions_.Observe(owner, changed);
    }
    profile->Appearance({}, base::BindOnce(&SettingsHandler::Show,
                                           weak_factory_.GetWeakPtr(), false));
  }

  void Set(const base::ListValue& args) {
    auto profile = TrustedProfile(web_ui(), kSettingsHost, false);
    if (!profile || !IsJavascriptAllowed()) {
      return;
    }
    base::DictValue appearance;
    const bool accepted =
        TrustedProfile(web_ui(), kSettingsHost, true) &&
        WriteSetting(*prefs_.prefs(), reporting_.prefs(), search_, permissions_,
                     web_ui(), args, appearance);
    // Reply even on refusal. Controls always return to the persisted choice.
    profile->Appearance(std::move(appearance),
                        base::BindOnce(&SettingsHandler::Show,
                                       weak_factory_.GetWeakPtr(), !accepted));
  }

  // Setup can install, register or remove this copy while Settings is open, so
  // look again for every reply. One sequence keeps the replies in order.
  void Show(bool refused, base::DictValue appearance) {
    distribution_reader_->PostTaskAndReplyWithResult(
        FROM_HERE, base::BindOnce(&ReadDistribution),
        base::BindOnce(&SettingsHandler::Render, weak_factory_.GetWeakPtr(),
                       refused, std::move(appearance)));
  }

  void Render(bool refused,
              base::DictValue appearance,
              Distribution distribution) {
    if (!IsJavascriptAllowed() ||
        !TrustedProfile(web_ui(), kSettingsHost, false)) {
      return;
    }
    auto state = ReadSettings(*prefs_.prefs(),
                              SupportsVerticalTabs(web_ui()->GetWebContents()),
                              distribution);
    state.Set("appearance", std::move(appearance));
    search_.AddTo(state, AllowsPrivateWindows(web_ui()));
    permissions_.AddTo(state);
    if (const auto* local = reporting_.prefs()) {
      base::DictValue reporting;
      base::DictValue can_stop;
      for (const auto& [key, pref] : kReporting) {
        reporting.Set(key, local->GetBoolean(pref));
        can_stop.Set(key, local->IsUserModifiablePreference(pref));
      }
      state.Set("reporting", std::move(reporting));
      state.Set("canStopReporting", std::move(can_stop));
    }
    if (refused) {
      state.Set("error",
                "This setting could not be changed. Try again or check your "
                "browser policy.");
    }
    CallJavascriptFunction("wayfinchSettings", base::Value(std::move(state)));
  }

  void Open(const base::ListValue& args) {
    if (args.size() != 1 || !args[0].is_string() ||
        !TrustedProfile(web_ui(), kSettingsHost, true)) {
      return;
    }
    for (const auto& [key, url] : kDestinations) {
      if (key == args[0].GetString() &&
          (key != "privateSearch" || AllowsPrivateWindows(web_ui()))) {
        web_ui()->GetWebContents()->GetController().LoadURL(
            GURL(url), {}, ui::PAGE_TRANSITION_AUTO_BOOKMARK, {});
        return;
      }
    }
    for (const auto& [key, action] : kSetupActions) {
      if (key == args[0].GetString()) {
        StartSetup(action);
        return;
      }
    }
  }

  // Open() has already checked the document and used up the click. Leaving the
  // browser also requires that this page is what the user sees, with no
  // navigation under way.
  void StartSetup(SetupAction action) {
    auto* contents = web_ui()->GetWebContents();
    if (!IsJavascriptAllowed() || !OwnsDocument(contents) ||
        contents->GetController().GetPendingEntry() ||
        contents->HasUncommittedNavigationInPrimaryMainFrame()) {
      return;
    }
    base::ThreadPool::PostTaskAndReplyWithResult(
        FROM_HERE,
        {base::MayBlock(), base::TaskPriority::USER_BLOCKING,
         base::TaskShutdownBehavior::SKIP_ON_SHUTDOWN},
        base::BindOnce(&OpenSetup, action),
        base::BindOnce(&SettingsHandler::SetupStarted,
                       weak_factory_.GetWeakPtr(), action));
  }

  void SetupStarted(SetupAction action, bool started) {
    if (started || !IsJavascriptAllowed() ||
        !TrustedProfile(web_ui(), kSettingsHost, false)) {
      return;
    }
    // The page matches each wayfinchSettings reply to a request, so report this
    // on its own. The page gets the action's name and no reason or path.
    for (const auto& [key, candidate] : kSetupActions) {
      if (candidate == action) {
        CallJavascriptFunction("wayfinchSetupFailed", base::Value(key));
      }
    }
    // The installation may have changed since the page last read it.
    Changed();
  }

  const scoped_refptr<base::SequencedTaskRunner> distribution_reader_ =
      base::ThreadPool::CreateSequencedTaskRunner(
          {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
           base::TaskShutdownBehavior::SKIP_ON_SHUTDOWN});
  base::CallbackListSubscription changes_;
  PrefChangeRegistrar prefs_;
  PrefChangeRegistrar reporting_;
  PermissionSettings permissions_;
  SearchSettings search_;
  base::WeakPtrFactory<SettingsHandler> weak_factory_{this};
};
}  // namespace

std::unique_ptr<content::WebUIMessageHandler> MakeSettingsHandler() {
  return std::make_unique<SettingsHandler>();
}
}  // namespace wayfinch

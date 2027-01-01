// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/page.h"

#include <algorithm>
#include <map>
#include <memory>
#include <set>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "base/callback_list.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/memory/ref_counted_memory.h"
#include "base/memory/weak_ptr.h"
#include "base/unguessable_token.h"
#include "base/values.h"
#include "chrome/browser/prefs/incognito_mode_prefs.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/global_browser_collection.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/browser_context.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/navigation_entry.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/weak_document_ptr.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_contents_observer.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_controller.h"
#include "content/public/browser/web_ui_data_source.h"
#include "content/public/browser/web_ui_message_handler.h"
#include "content/public/browser/webui_config.h"
#include "content/public/browser/webui_config_map.h"
#include "content/public/common/url_constants.h"
#include "ui/base/page_transition_types.h"
#include "url/gurl.h"
#include "url/origin.h"
#include "wayfinch/hooks.h"
#include "wayfinch/packages.h"
#include "wayfinch/profile.h"
#include "wayfinch/resources.h"
#include "wayfinch/wayfinch.h"

namespace wayfinch {
namespace {
// An exception is a choice about an open, committed page. Never accept an
// origin supplied by the renderer, including a URL from the address bar.
std::string SiteOrigin(Profile& profile, content::WebContents* contents) {
  if (!contents || contents->IsBeingDestroyed() ||
      !profile.Owns(contents->GetBrowserContext()) ||
      contents->GetController().GetPendingEntry()) {
    return {};
  }
  const auto* entry = contents->GetController().GetLastCommittedEntry();
  auto* frame = contents->GetPrimaryMainFrame();
  const auto& url = frame->GetLastCommittedURL();
  if (!entry || entry->GetPageType() != content::PAGE_TYPE_NORMAL ||
      entry->IsViewSourceMode() ||
      !entry->GetVirtualURL().SchemeIsHTTPOrHTTPS() || !frame->IsActive() ||
      !frame->IsRenderFrameLive() || frame->IsErrorDocument() ||
      !url.SchemeIsHTTPOrHTTPS() || url.has_username() || url.has_password() ||
      !frame->GetLastCommittedOrigin().IsSameOriginWith(url)) {
    return {};
  }
  return frame->GetLastCommittedOrigin().Serialize();
}

class Handler : public content::WebUIMessageHandler,
                public content::WebContentsObserver {
 public:
  void RegisterMessages() override {
    Observe(web_ui()->GetWebContents());
    web_ui()->RegisterMessageCallback(
        "wayfinchInspect",
        base::BindRepeating(&Handler::Inspect, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchChange",
        base::BindRepeating(&Handler::Change, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchImport",
        base::BindRepeating(&Handler::Import, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchReviewRules",
        base::BindRepeating(&Handler::ReviewRules, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchOpenSites",
        base::BindRepeating(&Handler::OpenSites, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchException",
        base::BindRepeating(&Handler::Exception, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchSearch",
        base::BindRepeating(&Handler::Search, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchNewTab",
        base::BindRepeating(&Handler::NewTab, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchStartRecording",
        base::BindRepeating(&Handler::Recording, base::Unretained(this), true));
    web_ui()->RegisterMessageCallback(
        "wayfinchStopRecording",
        base::BindRepeating(&Handler::Recording, base::Unretained(this),
                            false));
    web_ui()->RegisterMessageCallback(
        "wayfinchRecallOpen",
        base::BindRepeating(&Handler::ResultAction, base::Unretained(this),
                            false));
    web_ui()->RegisterMessageCallback(
        "wayfinchRecallForget",
        base::BindRepeating(&Handler::ResultAction, base::Unretained(this),
                            true));
    web_ui()->RegisterMessageCallback(
        "wayfinchRecallClear",
        base::BindRepeating(&Handler::Clear, base::Unretained(this)));
  }

 private:
  void OnJavascriptDisallowed() override {
    changes_ = {};
    weak_factory_.InvalidateWeakPtrs();
    addresses_.clear();
    choices_.clear();
  }

  void OnVisibilityChanged(content::Visibility visibility) override {
    if (visibility != content::Visibility::VISIBLE) {
      addresses_.clear();
      choices_.clear();
    }
  }

  base::WeakPtr<Profile> GetProfile(bool require_gesture) {
    return TrustedProfile(web_ui(), kFeaturesHost, require_gesture);
  }

  void NewTab(const base::ListValue& args) {
    if (IsJavascriptAllowed() && args.empty() && GetProfile(true)) {
      web_ui()->GetWebContents()->GetController().LoadURL(
          GURL("chrome://newtab/"), {}, ui::PAGE_TRANSITION_AUTO_BOOKMARK, {});
    }
  }

  void Inspect(const base::ListValue& args) {
    auto profile = GetProfile(false);
    if (!profile || !args.empty()) {
      return;
    }
    AllowJavascript();
    if (!changes_) {
      changes_ = profile->ObserveChanges(
          base::BindRepeating(&Handler::Changed, weak_factory_.GetWeakPtr()));
    }
    profile->Inspect(
        base::BindOnce(&Handler::Status, weak_factory_.GetWeakPtr()));
  }

  void Changed() {
    choices_.clear();
    auto profile = GetProfile(false);
    if (!profile || !IsJavascriptAllowed()) {
      return;
    }
    const bool expired = results_epoch_ != profile->ResultsEpoch();
    if (expired) {
      addresses_.clear();
      results_epoch_ = profile->ResultsEpoch();
    }
    CallJavascriptFunction("wayfinchChanged", base::Value(expired));
  }

  void Change(const base::ListValue& args) {
    if (!IsJavascriptAllowed()) {
      return;
    }
    if (args.size() != 4 || !args[0].is_string() || !args[1].is_int() ||
        !args[2].is_string() || !args[3].is_string() ||
        args[3].GetString().size() > 20) {
      CallJavascriptFunction("wayfinchRefused");
      return;
    }
    const auto& id = args[0].GetString();
    const auto& rules = args[2].GetString();
    const int action = args[1].GetInt();
    auto profile = GetProfile(true);
    if (!profile || (id != "blocking" && id != "recall") ||
        action < WAYFINCH_INSTALL || action > WAYFINCH_REMOVE ||
        rules.size() > 128 * 1024 ||
        (!rules.empty() && (id != "blocking" || action != WAYFINCH_ENABLE))) {
      CallJavascriptFunction("wayfinchRefused");
      return;
    }
    profile->Change(
        id, action, rules, args[3].GetString(),
        base::BindOnce(&Handler::Status, weak_factory_.GetWeakPtr()));
  }

  void Import(const base::ListValue& args) {
    if (!IsJavascriptAllowed()) {
      return;
    }
    auto profile = GetProfile(true);
    if (!profile || args.size() != 3 || !args[0].is_string() ||
        !args[1].is_string() || !args[2].is_string() ||
        args[2].GetString().size() > 20) {
      CallJavascriptFunction("wayfinchRefused");
      return;
    }
    const auto& id = args[0].GetString();
    const auto& data = args[1].GetString();
    const Package* package = id == kBlocking.id ? &kBlocking
                             : id == kRecall.id ? &kRecall
                                                : nullptr;
    if (!package || (!data.empty() && data.size() != package->ImportLength())) {
      CallJavascriptFunction("wayfinchRefused");
      return;
    }
    profile->Import(
        id, data, args[2].GetString(),
        base::BindOnce(&Handler::Status, weak_factory_.GetWeakPtr()));
  }

  void ReviewRules(const base::ListValue& args) {
    if (!IsJavascriptAllowed()) {
      return;
    }
    auto profile = GetProfile(true);
    if (!profile || args.size() != 3 || !args[0].is_string() ||
        args[0].GetString().size() > 128 * 1024 || !args[1].is_string() ||
        args[1].GetString().size() > 20 || !args[2].is_bool()) {
      CallJavascriptFunction("wayfinchRefused");
      return;
    }
    profile->ReviewRules(
        args[0].GetString(), args[1].GetString(), args[2].GetBool(),
        base::BindOnce(&Handler::Status, weak_factory_.GetWeakPtr()));
  }

  void OpenSites(const base::ListValue& args) {
    choices_.clear();
    if (!IsJavascriptAllowed()) {
      return;
    }
    auto profile = GetProfile(true);
    if (!profile || !profile->BlockingActive() || !args.empty()) {
      CallJavascriptFunction("wayfinchRefused");
      return;
    }
    base::ListValue sites;
    std::set<std::string> seen;
    GlobalBrowserCollection::GetInstance()->ForEach(
        [&](BrowserWindowInterface* browser) {
          if (browser->GetType() != BrowserWindowInterface::TYPE_NORMAL ||
              browser->IsDeleteScheduled() ||
              !profile->Owns(browser->GetProfile())) {
            return true;
          }
          for (auto* tab : browser->GetAllTabInterfaces()) {
            auto* contents = tab->GetContents();
            auto origin = SiteOrigin(*profile, contents);
            if (origin.empty() || origin.size() >= 8192 ||
                !seen.insert(origin).second) {
              continue;
            }
            const auto key = base::UnguessableToken::Create().ToString();
            choices_.emplace(
                key,
                Site{origin,
                     contents->GetPrimaryMainFrame()->GetWeakDocumentPtr()});
            sites.Append(
                base::DictValue().Set("key", key).Set("origin", origin));
          }
          return true;
        });
    CallJavascriptFunction("wayfinchSites", base::Value(std::move(sites)));
  }

  void Exception(const base::ListValue& args) {
    if (!IsJavascriptAllowed()) {
      return;
    }
    auto profile = GetProfile(true);
    if (!profile || args.size() != 3 || !args[0].is_bool() ||
        !args[1].is_string() || args[1].GetString().size() >= 8192 ||
        !args[2].is_string() || args[2].GetString().size() > 20) {
      CallJavascriptFunction("wayfinchRefused");
      return;
    }
    const bool allow = args[0].GetBool();
    std::string origin = args[1].GetString();
    if (allow) {
      const auto choice = choices_.find(origin);
      auto* frame = choice == choices_.end()
                        ? nullptr
                        : choice->second.document.AsRenderFrameHostIfValid();
      auto* contents =
          frame ? content::WebContents::FromRenderFrameHost(frame) : nullptr;
      if (!profile->BlockingActive() || !contents ||
          frame != contents->GetPrimaryMainFrame() ||
          SiteOrigin(*profile, contents) != choice->second.origin) {
        choices_.clear();
        CallJavascriptFunction("wayfinchRefused");
        return;
      }
      origin = choice->second.origin;
    }
    // Revocation can only remove an exact existing entry in this profile.
    choices_.clear();
    profile->ChangeException(
        std::move(origin), args[2].GetString(), allow,
        base::BindOnce(&Handler::Status, weak_factory_.GetWeakPtr()));
  }

  void Status(base::DictValue state) {
    if (auto profile = GetProfile(false);
        profile && profile->BlockingActive()) {
      state.Set("lastBlock", profile->LastBlock().Clone());
    }
    if (state.FindBool("forgotten").value_or(false) ||
        !state.FindDict("recall")->FindBool("active").value_or(false)) {
      addresses_.clear();
    }
    CallJavascriptFunction("wayfinchStatus", base::Value(std::move(state)));
  }

  void Recording(bool start, const base::ListValue& args) {
    if (!IsJavascriptAllowed()) {
      return;
    }
    auto profile = GetProfile(true);
    if (!profile || args.size() != (start ? 2u : 0u) ||
        !std::ranges::all_of(args, [](const base::Value& value) {
          return value.is_string() && value.GetString().size() <= 128 * 1024 &&
                 value.GetString().find('\0') == std::string::npos;
        })) {
      CallJavascriptFunction("wayfinchRefused");
      return;
    }
    profile->Recording(
        start, start ? args[0].GetString() : "",
        start ? args[1].GetString() : "",
        base::BindOnce(&Handler::Status, weak_factory_.GetWeakPtr()));
  }

  void Search(const base::ListValue& args) {
    if (!IsJavascriptAllowed() || args.size() != 1 || !args[0].is_string()) {
      return;
    }
    auto profile = GetProfile(true);
    if (!profile || args[0].GetString().size() > 2048) {
      CallJavascriptFunction("wayfinchRefused");
      return;
    }
    addresses_.clear();
    profile->Search(
        args[0].GetString(),
        base::BindOnce(&Handler::Results, weak_factory_.GetWeakPtr(),
                       profile->ResultsEpoch()));
  }

  void Results(uint64_t epoch, std::string hits) {
    auto profile = GetProfile(false);
    if (!profile || profile->ResultsEpoch() != epoch ||
        web_contents()->GetVisibility() != content::Visibility::VISIBLE) {
      hits = "expired";
    }
    // The renderer can refer only to the latest visible results by position.
    // It never supplies an address for navigation or deletion.
    addresses_.clear();
    results_epoch_ = profile ? profile->ResultsEpoch() : 0;
    if (auto list = base::JSONReader::ReadList(hits, base::JSON_PARSE_RFC)) {
      for (const auto& hit : *list) {
        auto* url = hit.is_dict() ? hit.GetDict().FindString("url") : nullptr;
        addresses_.push_back(url ? *url : "");
      }
    }
    CallJavascriptFunction("wayfinchResults", base::Value(std::move(hits)));
  }

  void ResultAction(bool forget, const base::ListValue& args) {
    if (!IsJavascriptAllowed()) {
      return;
    }
    auto profile = GetProfile(true);
    if (!profile || profile->ResultsEpoch() != results_epoch_ ||
        args.size() != 1 || !args[0].is_int() || args[0].GetInt() < 0 ||
        static_cast<size_t>(args[0].GetInt()) >= addresses_.size()) {
      CallJavascriptFunction("wayfinchRefused");
      return;
    }
    const auto& address = addresses_[args[0].GetInt()];
    const GURL url(address);
    if (address.empty() || address.find('\0') != std::string::npos ||
        !url.is_valid() || !url.SchemeIsHTTPOrHTTPS() || url.has_username() ||
        url.has_password()) {
      CallJavascriptFunction("wayfinchRefused");
      return;
    }
    if (forget) {
      profile->Forget(address, base::BindOnce(&Handler::Status,
                                              weak_factory_.GetWeakPtr()));
    } else {
      web_contents()->GetController().LoadURL(
          url, {}, ui::PAGE_TRANSITION_AUTO_BOOKMARK, {});
    }
  }

  void Clear(const base::ListValue& args) {
    if (!IsJavascriptAllowed()) {
      return;
    }
    auto profile = GetProfile(true);
    if (!profile || !args.empty()) {
      CallJavascriptFunction("wayfinchRefused");
      return;
    }
    profile->Forget(
        {}, base::BindOnce(&Handler::Status, weak_factory_.GetWeakPtr()));
  }

  struct Site {
    std::string origin;
    content::WeakDocumentPtr document;
  };
  std::map<std::string, Site> choices_;
  std::vector<std::string> addresses_;
  uint64_t results_epoch_ = 0;
  base::CallbackListSubscription changes_;
  base::WeakPtrFactory<Handler> weak_factory_{this};
};

const char* Lookup(Surface surface, std::string_view path) {
  // WebUI includes the fragment on direct navigation, unlike a hash change
  // in an existing document. A fragment alone always names the same root
  // document. Keep assets and query strings subject to the exact list.
  if (path.starts_with('#')) {
    path = {};
  }
  std::span<const Resource> page;
  switch (surface) {
    case Surface::kHome:
      page = kHomeResources;
      break;
    case Surface::kFeatures:
      page = kFeaturesResources;
      break;
    case Surface::kSettings:
      page = kSettingsResources;
      break;
    case Surface::kPrivate:
      page = kPrivateResources;
      break;
  }
  if (auto file = std::ranges::find(page, path, &Resource::path);
      file != page.end()) {
    return file->data;
  }
  // The private page has a single fixed look, independent of the profile.
  if (surface == Surface::kPrivate && path != "palettes.css" &&
      path != "iris/mark-dark.svg" && path != "iris/lockup-dark.svg") {
    return nullptr;
  }
  auto artwork = std::span<const Resource>(kArtwork);
  auto file = std::ranges::find(artwork, path, &Resource::path);
  return file == artwork.end() ? nullptr : file->data;
}

class Page : public content::WebUIController {
 public:
  explicit Page(content::WebUI* ui) : content::WebUIController(ui) {
    ui->AddMessageHandler(std::make_unique<Handler>());
    ServePage(ui, Surface::kFeatures);
  }

  bool IsJavascriptErrorReportingEnabled() override { return false; }
  WEB_UI_CONTROLLER_TYPE_DECL();
};
WEB_UI_CONTROLLER_TYPE_IMPL(Page)

class SettingsPage : public content::WebUIController {
 public:
  explicit SettingsPage(content::WebUI* ui) : content::WebUIController(ui) {
    ui->AddMessageHandler(MakeSettingsHandler());
    ServePage(ui, Surface::kSettings);
  }

  bool IsJavascriptErrorReportingEnabled() override { return false; }
  WEB_UI_CONTROLLER_TYPE_DECL();
};
WEB_UI_CONTROLLER_TYPE_IMPL(SettingsPage)

template <class Controller>
class Config : public content::DefaultWebUIConfig<Controller> {
 public:
  explicit Config(const char* host)
      : content::DefaultWebUIConfig<Controller>(content::kChromeUIScheme,
                                                host) {}
  bool IsWebUIEnabled(content::BrowserContext* context) override {
    return IsUserProfile(context);
  }
};

// A URL rewrite alone leaves the old virtual address on a privileged page.
// Navigate instead, so the new tab's actual and displayed addresses agree.
// The redirect has no handlers and accepts no user-supplied destination.
class WelcomeRedirect final : public content::WebUIController {
 public:
  explicit WelcomeRedirect(content::WebUI* ui) : content::WebUIController(ui) {
    auto* context = ui->GetWebContents()->GetBrowserContext();
    auto* source = content::WebUIDataSource::CreateAndAdd(context, "welcome");
    source->SetRequestFilter(
        base::BindRepeating(
            [](const std::string& path) { return path.empty(); }),
        base::BindRepeating(
            [](bool regular, const std::string&,
               content::WebUIDataSource::GotDataCallback done) {
              std::move(done).Run(base::MakeRefCounted<base::RefCountedString>(
                  regular
                      ? R"(<meta http-equiv="refresh" content="0;url=chrome://newtab/#quick-setup">)"
                      : R"(<meta http-equiv="refresh" content="0;url=chrome://newtab/">)"));
            },
            IsUserProfile(context)));
  }
  WEB_UI_CONTROLLER_TYPE_DECL();
};
WEB_UI_CONTROLLER_TYPE_IMPL(WelcomeRedirect)

// Keep the upstream eligibility checks and pages for Tor, guest and
// enterprise isolated profiles.
class NewTabConfig final : public content::WebUIConfig {
 public:
  explicit NewTabConfig(std::unique_ptr<content::WebUIConfig> upstream)
      : WebUIConfig(upstream->scheme(), upstream->host()),
        upstream_(std::move(upstream)) {}

  bool IsWebUIEnabled(content::BrowserContext* context) override {
    return upstream_->IsWebUIEnabled(context);
  }

  bool ShouldHandleURL(const GURL& url) override {
    return upstream_->ShouldHandleURL(url);
  }

  std::unique_ptr<content::WebUIController> CreateWebUIController(
      content::WebUI* ui,
      const GURL& url) override {
    auto* context = ui->GetWebContents()->GetBrowserContext();
    if (host() == "welcome" &&
        (IsUserProfile(context) || IsOrdinaryPrivate(context))) {
      return std::make_unique<WelcomeRedirect>(ui);
    }
    if (host() == kHomeHost && IsOrdinaryPrivate(context)) {
      return CreatePrivateNewTab(ui);
    }
    return upstream_->CreateWebUIController(ui, url);
  }

 private:
  const std::unique_ptr<content::WebUIConfig> upstream_;
};
}  // namespace

bool AllowsPrivateWindows(content::WebUI* ui) {
  // Parental controls or an enterprise window can supersede the profile pref.
  return IncognitoModePrefs::IsIncognitoTypeAllowed(
      ::Profile::FromWebUI(ui),
      IncognitoModePrefs::IncognitoModeType::kStandard);
}

bool IsOrdinaryPrivate(content::BrowserContext* context) {
  auto* profile = ::Profile::FromBrowserContext(context);
  // Brave also classifies Tor as primary incognito.
  return profile->IsIncognitoProfile() && profile->IsPrimaryOTRProfile() &&
         !profile->IsTor() && !profile->IsGuestSession() &&
         !profile->IsEnterpriseIsolatedModeProfile();
}

bool OwnsDocument(content::WebContents* contents) {
  if (!contents ||
      !contents->GetVisibleURL().SchemeIs(content::kChromeUIScheme)) {
    return false;
  }
  auto& navigation = contents->GetController();
  const auto* entry = navigation.GetVisibleEntry();
  if (!entry || entry != navigation.GetLastCommittedEntry() ||
      entry->GetPageType() != content::PAGE_TYPE_NORMAL ||
      entry->IsViewSourceMode() ||
      entry->GetURL() != contents->GetVisibleURL() ||
      entry->GetURL() != entry->GetVirtualURL()) {
    return false;
  }
  // Require the actual controller as well as its exact internal URL. A section
  // link can change the fragment without changing the underlying document.
  auto* ui = contents->GetWebUI();
  auto* controller = ui ? ui->GetController() : nullptr;
  if (!controller || !controller->GetType() ||
      ui->GetRenderFrameHost() != contents->GetPrimaryMainFrame()) {
    return false;
  }
  const auto url = entry->GetURL().GetWithoutRef();
  auto* context = contents->GetBrowserContext();
  if (!IsUserProfile(context)) {
    return url == GURL("chrome://newtab/") && IsOrdinaryPrivate(context) &&
           IsPrivateNewTabController(*controller);
  }
  return (url == GURL(kFeaturesURL) && controller->GetAs<Page>()) ||
         (url == GURL(kSettingsURL) && controller->GetAs<SettingsPage>()) ||
         (url == GURL("chrome://newtab/") && IsNewTabController(*controller));
}

bool OwnsLocation(content::WebContents* contents, const GURL& displayed_url) {
  return contents && displayed_url.SchemeIs(content::kChromeUIScheme) &&
         (displayed_url.host() == kFeaturesHost ||
          displayed_url.host() == kSettingsHost) &&
         displayed_url == contents->GetVisibleURL() && OwnsDocument(contents);
}

bool TrustedDocument(content::WebUI* ui,
                     const char* host,
                     bool require_gesture) {
  auto* contents = ui->GetWebContents();
  auto* frame = contents->GetPrimaryMainFrame();
  const auto& url = frame->GetLastCommittedURL();
  if (frame != ui->GetRenderFrameHost() || !frame->IsActive() ||
      !url.SchemeIs(content::kChromeUIScheme) || url.host() != host ||
      (require_gesture &&
       (contents->GetVisibility() != content::Visibility::VISIBLE ||
        !frame->ConsumeTransientUserActivation()))) {
    return false;
  }
  return true;
}

base::WeakPtr<Profile> TrustedProfile(content::WebUI* ui,
                                      const char* host,
                                      bool require_gesture) {
  if (!TrustedDocument(ui, host, require_gesture)) {
    return {};
  }
  return Profile::For(ui->GetWebContents()->GetBrowserContext());
}

base::DictValue AppearanceChange(const base::ListValue& args) {
  if (args.size() != 2 || !args[0].is_string() || !args[1].is_string() ||
      args[1].GetString().size() > 16) {
    return {};
  }
  const auto& key = args[0].GetString();
  if (key != "palette" && key != "mode") {
    return {};
  }
  // The core validates the palette and mode names before writing.
  return base::DictValue().Set(key, args[1].GetString());
}

void ServePage(content::WebUI* ui, Surface surface) {
  const char* host = surface == Surface::kFeatures   ? kFeaturesHost
                     : surface == Surface::kSettings ? kSettingsHost
                                                     : kHomeHost;
  if (surface == Surface::kHome || surface == Surface::kFeatures) {
    // This callback belongs to the WebUI and accepts no renderer-provided URL.
    ui->RegisterMessageCallback(
        "wayfinchOpenSettings",
        base::BindRepeating(
            [](content::WebUI* source, const char* host,
               const base::ListValue& args) {
              if (args.empty() && TrustedProfile(source, host, true)) {
                source->GetWebContents()->GetController().LoadURL(
                    GURL(kSettingsURL), {}, ui::PAGE_TRANSITION_AUTO_BOOKMARK,
                    {});
              }
            },
            base::Unretained(ui), host));
  }
  auto* source = content::WebUIDataSource::CreateAndAdd(
      ui->GetWebContents()->GetBrowserContext(), host);
  source->SetRequestFilter(
      base::BindRepeating(
          [](Surface page, const std::string& path) {
            return Lookup(page, path) != nullptr;
          },
          surface),
      base::BindRepeating(
          [](Surface page, const std::string& path,
             content::WebUIDataSource::GotDataCallback done) {
            std::move(done).Run(base::MakeRefCounted<base::RefCountedString>(
                std::string(Lookup(page, path))));
          },
          surface));
}

void RegisterPages(content::WebUIConfigMap& map) {
  for (const auto* url : {"chrome://newtab/", "chrome://welcome/"}) {
    if (auto upstream = map.RemoveConfig(GURL(url))) {
      map.AddWebUIConfig(std::make_unique<NewTabConfig>(std::move(upstream)));
    }
  }
  map.AddWebUIConfig(std::make_unique<Config<Page>>(kFeaturesHost));
  map.AddWebUIConfig(std::make_unique<Config<SettingsPage>>(kSettingsHost));
}
}  // namespace wayfinch

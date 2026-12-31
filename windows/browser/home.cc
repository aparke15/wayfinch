// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/hooks.h"

#include <algorithm>
#include <memory>
#include <string>
#include <string_view>
#include <utility>

#include "base/callback_list.h"
#include "base/feature_list.h"
#include "base/functional/bind.h"
#include "base/memory/weak_ptr.h"
#include "base/scoped_observation.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "base/values.h"
#include "brave/browser/ui/commands/accelerator_service.h"
#include "brave/browser/ui/commands/accelerator_service_factory.h"
#include "brave/components/commands/common/features.h"
#include "chrome/app/chrome_command_ids.h"
#include "chrome/browser/autocomplete/chrome_autocomplete_scheme_classifier.h"
#include "chrome/browser/bookmarks/bookmark_model_factory.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/search_engines/template_url_service_factory.h"
#include "chrome/browser/ui/bookmarks/bookmark_bar_controller.h"
#include "chrome/browser/ui/browser_commands.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "components/bookmarks/browser/base_bookmark_model_observer.h"
#include "components/bookmarks/browser/bookmark_model.h"
#include "components/omnibox/browser/autocomplete_input.h"
#include "components/policy/core/common/policy_pref_names.h"
#include "components/prefs/pref_change_registrar.h"
#include "components/search_engines/template_url.h"
#include "components/search_engines/template_url_service.h"
#include "components/search_engines/template_url_service_observer.h"
#include "components/strings/grit/components_strings.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/navigation_entry.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_contents_observer.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_controller.h"
#include "content/public/browser/web_ui_message_handler.h"
#include "ui/base/accelerators/accelerator.h"
#include "ui/base/l10n/l10n_util.h"
#include "ui/base/page_transition_types.h"
#include "url/gurl.h"
#include "wayfinch/page.h"
#include "wayfinch/profile.h"
#include "wayfinch/search_settings.h"

namespace wayfinch {
namespace {

// A colon can introduce a search operator or a phrase such as "TypeError: x".
// Keep unknown protocol links, drive paths and opaque tokens out of searches.
bool IsColonSearch(std::string_view input,
                   const ChromeAutocompleteSchemeClassifier& classifier) {
  const auto colon = input.find(':');
  if (colon == input.npos || colon <= 1) {
    return false;
  }
  const auto scheme = base::ToLowerASCII(input.substr(0, colon));
  if (classifier.GetInputTypeForScheme(scheme) !=
      metrics::OmniboxInputType::EMPTY) {
    return false;
  }
  const auto body = input.substr(colon + 1);
  const auto term = base::TrimWhitespaceASCII(body, base::TRIM_LEADING);
  if (term.empty() || term.front() == '/' || term.front() == '\\') {
    return false;
  }
  // Distinguish a separate @mention from credentials, including after a
  // space ("name: password@host"). C++ names can use a double colon.
  const auto at = term.find('@');
  if (at != term.npos && (at == 0 || !base::IsAsciiWhitespace(term[at - 1]))) {
    return false;
  }
  if (body.starts_with(':')) {
    return at == term.npos && body.size() > 1 &&
           (base::IsAsciiAlpha(body[1]) || body[1] == '_');
  }
  constexpr std::string_view kOperators[] = {
      "site",       "before",   "after",    "filetype", "ext",
      "define",     "related",  "intitle",  "inurl",    "intext",
      "allintitle", "allinurl", "allintext"};
  return body.size() != term.size() ||
         std::ranges::contains(kOperators, scheme);
}

// Use Chromium's address classification and the user's configured search
// provider. No keystrokes or suggestions leave this page while typing.
GURL Destination(::Profile* profile, const std::string& input) {
  if (input.empty() || input.size() > 32 * 1024 ||
      input.find('\0') != std::string::npos || !base::IsStringUTF8(input)) {
    return {};
  }
  auto text = base::UTF8ToUTF16(input);
  GURL url;
  url::Parsed parts;
  ChromeAutocompleteSchemeClassifier classifier(profile);
  auto type =
      AutocompleteInput::Parse(text, {}, classifier, &parts, nullptr, &url);
  if (type == metrics::OmniboxInputType::EMPTY) {
    return {};
  }
  if (type != metrics::OmniboxInputType::URL) {
    // For a separate @mention the parser can return QUERY instead of
    // UNKNOWN. In both cases recheck the protocol before searching.
    if (parts.scheme.is_nonempty() && !IsColonSearch(input, classifier)) {
      return {};
    }
    auto* provider = TemplateURLServiceFactory::GetForProfile(profile);
    if (!provider) {
      return {};
    }
    url = provider->GenerateSearchURLForDefaultSearchProvider(text);
  }
  if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS() || url.has_username() ||
      url.has_password()) {
    return {};
  }
  return url;
}

// Use the originating browser context, including the private window's own
// search service. Neither page can submit a provider URL or choose a profile.
bool NavigateToInput(content::WebUI* ui, const std::string& input) {
  const auto destination = Destination(::Profile::FromWebUI(ui), input);
  if (destination.is_empty()) {
    return false;
  }
  ui->GetWebContents()->GetController().LoadURL(destination, {},
                                                ui::PAGE_TRANSITION_TYPED, {});
  return true;
}

// The window that holds this page, if its own New private window command can
// run now. A preloaded page has no window yet. Enterprise isolated windows
// replace private windows with a different command, so they do not qualify.
BrowserWindowInterface* PrivateWindowOpener(content::WebUI* ui) {
  auto* tab = tabs::TabInterface::MaybeGetFromContents(ui->GetWebContents());
  auto* browser = tab ? tab->GetBrowserWindowInterface() : nullptr;
  auto* profile = ::Profile::FromWebUI(ui);
  if (!browser || browser->IsDeleteScheduled() ||
      browser->GetProfile() != profile || !AllowsPrivateWindows(ui) ||
      !chrome::SupportsCommand(browser, IDC_NEW_INCOGNITO_WINDOW) ||
      !chrome::IsCommandEnabled(browser, IDC_NEW_INCOGNITO_WINDOW)) {
    return nullptr;
  }
  return browser;
}

// Shortcuts can be changed or removed in settings, so never assume the default.
// The service is authoritative only while the browser takes its keys from it.
std::string PrivateWindowShortcut(content::WebUI* ui) {
  if (!base::FeatureList::IsEnabled(commands::features::kBraveCommands)) {
    return {};
  }
  auto* service = commands::AcceleratorServiceFactory::GetForContext(
      ui->GetWebContents()->GetBrowserContext());
  if (!service) {
    return {};
  }
  const auto shortcuts =
      service->GetAcceleratorsForCommand(IDC_NEW_INCOGNITO_WINDOW);
  return shortcuts.empty()
             ? std::string()
             : base::UTF16ToUTF8(shortcuts.front().GetShortcutText());
}

class HomeHandler : public content::WebUIMessageHandler,
                    public TemplateURLServiceObserver {
 public:
  explicit HomeHandler(bool restored) : restored_(restored) {}

  void RegisterMessages() override {
    web_ui()->RegisterMessageCallback(
        "wayfinchHome",
        base::BindRepeating(&HomeHandler::Read, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchAppearance",
        base::BindRepeating(&HomeHandler::Choose, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchNavigate",
        base::BindRepeating(&HomeHandler::Navigate, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchFeatures",
        base::BindRepeating(&HomeHandler::Features, base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchSearchSettings",
        base::BindRepeating(&HomeHandler::OpenSearchSettings,
                            base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchSearchChoices",
        base::BindRepeating(&HomeHandler::ReadSearchChoices,
                            base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchSetSearchEngine",
        base::BindRepeating(&HomeHandler::SetSearchEngine,
                            base::Unretained(this)));
    web_ui()->RegisterMessageCallback(
        "wayfinchPrivateWindow",
        base::BindRepeating(&HomeHandler::PrivateWindow,
                            base::Unretained(this)));
  }

 private:
  void OnJavascriptDisallowed() override {
    changes_ = {};
    privacy_.Reset();
    search_.Reset();
    search_choices_.reset();
    weak_factory_.InvalidateWeakPtrs();
  }

  void OnTemplateURLServiceShuttingDown() override { search_.Reset(); }

  void OnTemplateURLServiceChanged() override {
    if (IsJavascriptAllowed() &&
        web_ui()->GetWebContents()->GetVisibility() ==
            content::Visibility::VISIBLE &&
        TrustedProfile(web_ui(), kHomeHost, false)) {
      CallJavascriptFunction("wayfinchProvider", base::Value(ProviderName()));
    }
  }

  std::string ProviderName() const {
    auto* service = search_.GetSource();
    const auto* engine =
        service ? service->GetDefaultSearchProvider() : nullptr;
    return engine ? base::UTF16ToUTF8(engine->short_name()) : "";
  }

  void Changed() {
    if (IsJavascriptAllowed() && TrustedProfile(web_ui(), kHomeHost, false)) {
      CallJavascriptFunction("wayfinchChanged");
    }
  }

  void Read(const base::ListValue& args) {
    auto profile = TrustedProfile(web_ui(), kHomeHost, false);
    if (profile && args.empty()) {
      AllowJavascript();
      if (!changes_) {
        auto* owner = ::Profile::FromWebUI(web_ui());
        auto changed = base::BindRepeating(&HomeHandler::Changed,
                                           weak_factory_.GetWeakPtr());
        changes_ = profile->ObserveChanges(changed);
        privacy_.Init(owner->GetPrefs());
        privacy_.Add(policy::policy_prefs::kIncognitoModeAvailability, changed);
        if (auto* service = TemplateURLServiceFactory::GetForProfile(owner)) {
          search_.Observe(service);
        }
      }
      profile->Appearance(
          {}, base::BindOnce(&HomeHandler::Show, weak_factory_.GetWeakPtr()));
    }
  }

  void Choose(const base::ListValue& args) {
    auto profile = TrustedProfile(web_ui(), kHomeHost, true);
    auto change = AppearanceChange(args);
    if (!IsJavascriptAllowed() || !profile || change.empty()) {
      Read({});
      return;
    }
    profile->Appearance(
        std::move(change),
        base::BindOnce(&HomeHandler::Show, weak_factory_.GetWeakPtr()));
  }

  void Show(base::DictValue state) {
    auto profile = TrustedProfile(web_ui(), kHomeHost, false);
    if (!profile || !IsJavascriptAllowed()) {
      return;
    }
    auto* contents = web_ui()->GetWebContents();
    if (!restored_ &&
        contents->GetVisibility() == content::Visibility::VISIBLE &&
        OwnsDocument(contents) && profile->TakeWelcome()) {
      state.Set("welcome", true);
    }
    state.Set("searchName", ProviderName());
    if (PrivateWindowOpener(web_ui())) {
      state.Set("privateWindow", true);
      state.Set("privateShortcut", PrivateWindowShortcut(web_ui()));
    }
    CallJavascriptFunction("wayfinchHome", base::Value(std::move(state)));
  }

  void OpenSearchSettings(const base::ListValue& args) {
    if (args.empty() && TrustedProfile(web_ui(), kHomeHost, true)) {
      web_ui()->GetWebContents()->GetController().LoadURL(
          GURL("chrome://wayfinch-settings/#browsing"), {},
          ui::PAGE_TRANSITION_AUTO_BOOKMARK, {});
    }
  }

  // Quick setup asks for the list only when the user opens it. Until then this
  // tab neither builds the list nor watches for changes to it.
  void ReadSearchChoices(const base::ListValue& args) {
    if (!IsJavascriptAllowed() || !args.empty() ||
        !TrustedProfile(web_ui(), kHomeHost, false)) {
      return;
    }
    if (!search_choices_) {
      search_choices_ = std::make_unique<SearchSettings>();
      search_choices_->Observe(
          ::Profile::FromWebUI(web_ui()),
          base::BindRepeating(&HomeHandler::SearchChoicesChanged,
                              weak_factory_.GetWeakPtr()));
    }
    ShowSearchChoices({});
  }

  void SetSearchEngine(const base::ListValue& args) {
    if (!IsJavascriptAllowed() || !TrustedProfile(web_ui(), kHomeHost, false)) {
      return;
    }
    // During another navigation the click may not belong to this document.
    // Check that before TrustedProfile() uses up the activation.
    const bool chosen = search_choices_ && args.size() == 1 &&
                        args[0].is_string() &&
                        OwnsDocument(web_ui()->GetWebContents()) &&
                        TrustedProfile(web_ui(), kHomeHost, true) &&
                        search_choices_->Choose(args[0].GetString());
    // Reply even on refusal, so the page returns to the saved choice.
    ShowSearchChoices(base::DictValue().Set("chosen", chosen));
  }

  void ShowSearchChoices(base::DictValue state) {
    if (search_choices_) {
      search_choices_->AddRegularTo(state);
    }
    CallJavascriptFunction("wayfinchSearchChoices",
                           base::Value(std::move(state)));
  }

  // This can run while the service is still notifying its observers. Let the
  // page ask again instead of reading the list here.
  void SearchChoicesChanged() {
    if (IsJavascriptAllowed() &&
        web_ui()->GetWebContents()->GetVisibility() ==
            content::Visibility::VISIBLE &&
        TrustedProfile(web_ui(), kHomeHost, false)) {
      CallJavascriptFunction("wayfinchSearchChanged");
    }
  }

  void PrivateWindow(const base::ListValue& args) {
    auto* contents = web_ui()->GetWebContents();
    if (!IsJavascriptAllowed() || !args.empty() || !OwnsDocument(contents) ||
        !TrustedProfile(web_ui(), kHomeHost, true)) {
      return;
    }
    // Policy or the window may have changed since the page drew the button.
    auto* browser = PrivateWindowOpener(web_ui());
    auto* active = browser ? browser->GetActiveTabInterface() : nullptr;
    if (!active || active->GetContents() != contents) {
      Changed();
      return;
    }
    chrome::ExecuteCommand(browser, IDC_NEW_INCOGNITO_WINDOW);
  }

  void Features(const base::ListValue& args) {
    if (args.empty() && TrustedProfile(web_ui(), kHomeHost, true)) {
      web_ui()->GetWebContents()->GetController().LoadURL(
          GURL("chrome://wayfinch/"), {}, ui::PAGE_TRANSITION_AUTO_BOOKMARK,
          {});
    }
  }

  void Navigate(const base::ListValue& args) {
    if (!IsJavascriptAllowed() || args.size() != 1 || !args[0].is_string() ||
        !TrustedProfile(web_ui(), kHomeHost, true)) {
      return;
    }
    if (!NavigateToInput(web_ui(), args[0].GetString())) {
      CallJavascriptFunction("wayfinchNavigationError");
    }
  }

  const bool restored_;
  base::ScopedObservation<TemplateURLService, TemplateURLServiceObserver>
      search_{this};
  std::unique_ptr<SearchSettings> search_choices_;
  base::CallbackListSubscription changes_;
  PrefChangeRegistrar privacy_;
  base::WeakPtrFactory<HomeHandler> weak_factory_{this};
};

// The native controller checks for saved content at navigation and tab switch.
// While a new tab stays visible, also recheck after model load or an edit in
// another tab or window. No bookmark data goes to either new-tab document.
class BookmarkBarUpdates final : public content::WebContentsObserver,
                                 public bookmarks::BaseBookmarkModelObserver {
 public:
  explicit BookmarkBarUpdates(content::WebContents* contents)
      : content::WebContentsObserver(contents) {
    OnVisibilityChanged(contents->GetVisibility());
  }

 private:
  void OnVisibilityChanged(content::Visibility visibility) override {
    if (visibility != content::Visibility::VISIBLE) {
      Stop();
    } else if (!model_.IsObserving()) {
      if (auto* model = BookmarkModelFactory::GetForBrowserContext(
              web_contents()->GetBrowserContext())) {
        model_.Observe(model);
        BookmarkModelChanged();
      }
    }
  }

  void Stop() {
    model_.Reset();
    weak_.InvalidateWeakPtrs();
  }
  void BookmarkModelBeingDeleted() override { Stop(); }
  void WebContentsDestroyed() override { Stop(); }

  void BookmarkModelChanged() override {
    // Coalesce imports and let existing view observers finish the mutation.
    if (!weak_.HasWeakPtrs()) {
      base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
          FROM_HERE,
          base::BindOnce(&BookmarkBarUpdates::Refresh, weak_.GetWeakPtr()));
    }
  }

  void Refresh() {
    auto* tab = tabs::TabInterface::MaybeGetFromContents(web_contents());
    auto* window = tab ? tab->GetBrowserWindowInterface() : nullptr;
    if (window && !window->IsDeleteScheduled()) {
      if (auto* bar = BookmarkBarController::From(window)) {
        bar->UpdateBookmarkBarState(
            BookmarkBarController::StateChangeReason::kTabState);
      }
    }
  }

  base::ScopedObservation<bookmarks::BookmarkModel,
                          bookmarks::BookmarkModelObserver>
      model_{this};
  base::WeakPtrFactory<BookmarkBarUpdates> weak_{this};
};

class NewTab : public content::WebUIController {
 public:
  explicit NewTab(content::WebUI* ui)
      : content::WebUIController(ui), bookmarks_(ui->GetWebContents()) {
    // Chromium clears the restore flag at commit, before the page can ask
    // for its initial state. Read it while this navigation is pending.
    auto* pending = ui->GetWebContents()->GetController().GetPendingEntry();
    ui->AddMessageHandler(
        std::make_unique<HomeHandler>(pending && pending->IsRestored()));
    ServePage(ui, Surface::kHome);
  }
  bool IsJavascriptErrorReportingEnabled() override { return false; }
  WEB_UI_CONTROLLER_TYPE_DECL();

 private:
  BookmarkBarUpdates bookmarks_;
};
WEB_UI_CONTROLLER_TYPE_IMPL(NewTab)

// This controller has no profile adapter, appearance reader, settings routes
// or feature commands. The only action is a user-initiated navigation.
class PrivateHandler final : public content::WebUIMessageHandler {
 public:
  void RegisterMessages() override {
    web_ui()->RegisterMessageCallback(
        "wayfinchPrivateNavigate",
        base::BindRepeating(&PrivateHandler::Navigate, base::Unretained(this)));
  }

 private:
  void Navigate(const base::ListValue& args) {
    auto* contents = web_ui()->GetWebContents();
    if (args.size() != 1 || !args[0].is_string() ||
        !IsOrdinaryPrivate(contents->GetBrowserContext()) ||
        contents->GetLastCommittedURL().GetWithoutRef() !=
            GURL("chrome://newtab/") ||
        !TrustedDocument(web_ui(), kHomeHost, true)) {
      return;
    }
    if (!NavigateToInput(web_ui(), args[0].GetString())) {
      AllowJavascript();
      CallJavascriptFunction("wayfinchNavigationError");
    }
  }
};

class PrivateNewTab final : public content::WebUIController {
 public:
  explicit PrivateNewTab(content::WebUI* ui)
      : content::WebUIController(ui), bookmarks_(ui->GetWebContents()) {
    ui->OverrideTitle(l10n_util::GetStringUTF16(IDS_NEW_INCOGNITO_TAB_TITLE));
    ui->AddMessageHandler(std::make_unique<PrivateHandler>());
    ServePage(ui, Surface::kPrivate);
  }
  bool IsJavascriptErrorReportingEnabled() override { return false; }
  WEB_UI_CONTROLLER_TYPE_DECL();

 private:
  BookmarkBarUpdates bookmarks_;
};
WEB_UI_CONTROLLER_TYPE_IMPL(PrivateNewTab)
}  // namespace

std::unique_ptr<content::WebUIController> CreatePrivateNewTab(
    content::WebUI* ui) {
  return std::make_unique<PrivateNewTab>(ui);
}

content::WebUIController* CreateNewTab(content::WebUI* ui) {
  return new NewTab(ui);
}

bool IsNewTabController(content::WebUIController& controller) {
  return controller.GetAs<NewTab>();
}

bool IsPrivateNewTabController(content::WebUIController& controller) {
  return controller.GetAs<PrivateNewTab>();
}

}  // namespace wayfinch

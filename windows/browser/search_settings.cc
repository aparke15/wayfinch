// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/search_settings.h"

#include <string>
#include <utility>

#include "base/functional/bind.h"
#include "base/strings/strcat.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/utf_string_conversions.h"
#include "brave/components/search_engines/brave_prepopulated_engines.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/search_engines/template_url_service_factory.h"
#include "components/prefs/pref_service.h"
#include "components/search_engines/choice_made_location.h"
#include "components/search_engines/search_engine_settings_data_provider.h"
#include "components/search_engines/search_engines_pref_names.h"
#include "components/search_engines/template_url.h"
#include "components/search_engines/template_url_data.h"
#include "components/search_engines/template_url_id.h"
#include "components/search_engines/template_url_service.h"
#include "components/search_engines/template_url_starter_pack_data.h"

namespace wayfinch {
namespace {

std::string EngineId(const TemplateURL& engine) {
  return base::StrCat({"db:", base::NumberToString(engine.id().value())});
}

// For engines from GetDefaultSearchEnginePickerData() only. That list already
// drops an engine if another engine in it holds the same keyword. Do not add
// HiddenFromLists() here. It would also drop a regional engine whose keyword
// belongs to a custom, site search or extension engine outside the list.
bool Offered(const TemplateURLService& service, const TemplateURL& engine) {
  return engine.id() != kInvalidTemplateURLID &&
         engine.prepopulate_id() !=
             TemplateURLPrepopulateData::PREPOPULATED_ENGINE_ID_BRAVE_TOR &&
         service.CanMakeDefault(&engine);
}

// The regular profile stores the private default by GUID. Resolve it here and
// never ask for a private profile, which would create one.
TemplateURL* PrivateDefault(const PrefService& prefs,
                            TemplateURLService& service) {
  return service.GetTemplateURLForGUID(
      prefs.GetString(prefs::kSyncedDefaultPrivateSearchProviderGUID));
}

// CanMakeDefault() refuses the regular default, which is a valid private one.
// Check the engine's own properties instead.
bool PrivateEligible(TemplateURLService& service, const TemplateURL& engine) {
  return engine.id() != kInvalidTemplateURLID &&
         engine.type() == TemplateURL::NORMAL &&
         engine.prepopulate_id() !=
             TemplateURLPrepopulateData::PREPOPULATED_ENGINE_ID_BRAVE_TOR &&
         engine.starter_pack_id() ==
             template_url_starter_pack_data::StarterPackId::kNone &&
         engine.is_active() != TemplateURLData::ActiveStatus::kFalse &&
         !engine.CreatedByNonDefaultSearchProviderPolicy() &&
         engine.SupportsReplacement(service.search_terms_data()) &&
         !engine.sync_guid().empty() &&
         // Private windows look the engine up by GUID.
         service.GetTemplateURLForGUID(engine.sync_guid()) == &engine;
}

// Takes the regular picker's engines in their regional order, already without
// keyword duplicates. As in Offered(), a keyword held by an engine outside that
// list does not matter. Private windows find their engine by GUID. An eligible
// private default that the picker leaves out, such as a custom engine, goes
// last so that it can still be shown as the current choice.
TemplateURL::TemplateURLVector PrivateEngines(
    TemplateURLService& service,
    const TemplateURL::TemplateURLVector& picker,
    TemplateURL* selected) {
  TemplateURL::TemplateURLVector engines;
  bool found = false;
  for (TemplateURL* engine : picker) {
    if (PrivateEligible(service, *engine)) {
      engines.push_back(engine);
      found |= engine == selected;
    }
  }
  if (selected && !found && PrivateEligible(service, *selected)) {
    engines.push_back(selected);
  }
  return engines;
}

base::DictValue Option(const TemplateURL& engine) {
  return base::DictValue()
      .Set("value", EngineId(engine))
      .Set("name", base::UTF16ToUTF8(engine.short_name()));
}

}  // namespace

SearchSettings::SearchSettings() = default;
SearchSettings::~SearchSettings() = default;

void SearchSettings::Observe(::Profile* profile,
                             base::RepeatingClosure changed) {
  if (!profile || !profile->IsRegularProfile()) {
    return;
  }
  auto* service = TemplateURLServiceFactory::GetForProfile(profile);
  if (!service) {
    return;
  }
  changed_ = std::move(changed);
  private_default_.Init(profile->GetPrefs());
  private_default_.AddMultiple(
      {prefs::kSyncedDefaultPrivateSearchProviderGUID,
       prefs::kSyncedDefaultPrivateSearchProviderData},
      base::BindRepeating(&SearchSettings::OnTemplateURLServiceChanged,
                          base::Unretained(this)));
  service_.Observe(service);
  provider_ = service->CreateSearchEngineSettingsDataProvider();
  loaded_ = service->RegisterOnLoadedCallback(base::BindOnce(
      &SearchSettings::OnTemplateURLServiceChanged, base::Unretained(this)));
  service->Load();
}

void SearchSettings::Reset() {
  provider_.reset();
  loaded_ = {};
  service_.Reset();
  private_default_.Reset();
  changed_.Reset();
  choices_.clear();
  private_choices_.clear();
}

void SearchSettings::OnTemplateURLServiceChanged() {
  choices_.clear();
  private_choices_.clear();
  changed_.Run();
}

void SearchSettings::OnTemplateURLServiceShuttingDown() {
  Reset();
}

bool SearchSettings::PrivateManaged() const {
  // A policy or extension that controls the regular default also controls
  // private windows, whatever the stored private choice is.
  const auto& prefs = *private_default_.prefs();
  return !service_.GetSource()->CanDefaultSearchProviderBeModifiedByUser() ||
         !prefs.IsUserModifiablePreference(
             prefs::kSyncedDefaultPrivateSearchProviderGUID) ||
         !prefs.IsUserModifiablePreference(
             prefs::kSyncedDefaultPrivateSearchProviderData);
}

void SearchSettings::Refresh() {
  auto* service = service_.GetSource();
  const auto* current = service->GetDefaultSearchProvider();
  const bool loaded = service->loaded();
  const bool managed = !service->CanDefaultSearchProviderBeModifiedByUser();
  const bool private_managed = PrivateManaged();
  std::string selected;
  std::string private_selected;
  base::ListValue options;
  base::ListValue private_options;
  if (loaded && !managed && current) {
    // Keep the engine's regional order. Only send names and opaque IDs to
    // the page. Template URLs, keywords, history and favicons stay here.
    auto list = provider_->GetDefaultSearchEnginePickerData();
    for (const TemplateURL* engine : list.primary) {
      if (engine == current) {
        selected = EngineId(*engine);
      } else if (!Offered(*service, *engine)) {
        continue;
      }
      options.Append(Option(*engine));
    }
    if (selected.empty()) {
      options.clear();
    }
    if (!private_managed) {
      auto* private_default =
          PrivateDefault(*private_default_.prefs(), *service);
      for (const TemplateURL* engine :
           PrivateEngines(*service, list.primary, private_default)) {
        if (engine == private_default) {
          private_selected = EngineId(*engine);
        }
        private_options.Append(Option(*engine));
      }
    }
  }
  choices_.Set("loading", !loaded);
  choices_.Set("managed", managed);
  choices_.Set("editable", options.size() > 1);
  choices_.Set("value", selected);
  choices_.Set("options", std::move(options));
  private_choices_.Set("loading", !loaded);
  private_choices_.Set("managed", private_managed);
  // The stored engine may have been deleted. Report no selection, but let any
  // engine replace it.
  private_choices_.Set("editable", private_options.size() >
                                       (private_selected.empty() ? 0u : 1u));
  private_choices_.Set("value", private_selected);
  private_choices_.Set("options", std::move(private_options));
}

void SearchSettings::AddRegularTo(base::DictValue& state) {
  if (!service_.IsObserving()) {
    return;
  }
  if (choices_.empty()) {
    Refresh();
  }
  const auto* current = service_.GetSource()->GetDefaultSearchProvider();
  state.Set("searchName",
            current ? base::UTF16ToUTF8(current->short_name()) : "");
  state.Set("searchEngine", choices_.Clone());
}

void SearchSettings::AddTo(base::DictValue& state, bool private_allowed) {
  if (!service_.IsObserving()) {
    return;
  }
  AddRegularTo(state);
  auto* service = service_.GetSource();
  const auto* current = service->GetDefaultSearchProvider();
  if (!private_allowed) {
    state.Set("privateSearchEngine",
              base::DictValue().Set("unavailable", true));
    return;
  }
  const auto* private_current =
      service->CanDefaultSearchProviderBeModifiedByUser()
          ? PrivateDefault(*private_default_.prefs(), *service)
          : current;
  state.Set(
      "privateSearchName",
      private_current ? base::UTF16ToUTF8(private_current->short_name()) : "");
  state.Set("privateSearchEngine", private_choices_.Clone());
}

bool SearchSettings::Choose(std::string_view id) {
  if (!service_.IsObserving() || id.empty() || id.size() > 32) {
    return false;
  }
  // Service notifications invalidate the display cache immediately. A click
  // can arrive before the next read, so consult the live service here.
  auto* service = service_.GetSource();
  if (!service->loaded() || !service->GetDefaultSearchProvider() ||
      !service->CanDefaultSearchProviderBeModifiedByUser()) {
    return false;
  }
  // Validate against live choices again. Never parse an ID with the upstream
  // WebUI's CHECK-based parser or accept a renderer-provided engine URL.
  auto list = provider_->GetDefaultSearchEnginePickerData();
  for (TemplateURL* engine : list.primary) {
    if (EngineId(*engine) != id || !Offered(*service, *engine)) {
      continue;
    }
    // This shortcut is not the full regional choice screen. Leave that
    // screen's completion record to the browser's dedicated choice flow.
    service->SetUserSelectedDefaultSearchProvider(
        engine, search_engines::ChoiceMadeLocation::kOther);
    choices_.clear();
    return true;
  }
  return false;
}

bool SearchSettings::ChoosePrivate(std::string_view id) {
  if (!service_.IsObserving() || id.empty() || id.size() > 32) {
    return false;
  }
  // As above, trust only the live service and match IDs without parsing them.
  auto* service = service_.GetSource();
  if (!service->loaded() || !service->GetDefaultSearchProvider() ||
      PrivateManaged()) {
    return false;
  }
  auto& prefs = *private_default_.prefs();
  std::string guid;
  for (const TemplateURL* engine : PrivateEngines(
           *service, provider_->GetDefaultSearchEnginePickerData().primary,
           PrivateDefault(prefs, *service))) {
    if (EngineId(*engine) == id) {
      guid = engine->sync_guid();
      break;
    }
  }
  if (guid.empty()) {
    return false;
  }
  // NormalWindowSearchEngineProviderService already observes this pref and
  // refreshes the cached engine data. Open private windows also follow it.
  prefs.SetString(prefs::kSyncedDefaultPrivateSearchProviderGUID, guid);
  return prefs.GetString(prefs::kSyncedDefaultPrivateSearchProviderGUID) ==
         guid;
}
}  // namespace wayfinch

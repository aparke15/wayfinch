// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_SEARCH_SETTINGS_H_
#define WAYFINCH_SEARCH_SETTINGS_H_

#include <memory>
#include <string_view>

#include "base/callback_list.h"
#include "base/functional/callback.h"
#include "base/scoped_observation.h"
#include "base/values.h"
#include "components/prefs/pref_change_registrar.h"
#include "components/search_engines/template_url_service_observer.h"

class Profile;
class TemplateURLService;
namespace search_engines {
class SearchEngineSettingsDataProvider;
}

namespace wayfinch {

// Search defaults for regular windows and for the private windows opened from
// them. Both come from the regular profile. The service owns the providers and
// decides which choices this profile can make. No provider pointer survives a
// refresh.
class SearchSettings : public TemplateURLServiceObserver {
 public:
  SearchSettings();
  ~SearchSettings() override;
  // Does nothing unless |profile| is a regular profile.
  void Observe(::Profile* profile, base::RepeatingClosure changed);
  void Reset();
  void AddTo(base::DictValue& state, bool private_allowed);
  // Only the regular choice. The new tab has no use for the private one.
  void AddRegularTo(base::DictValue& state);
  bool Choose(std::string_view id);
  bool ChoosePrivate(std::string_view id);

 private:
  void OnTemplateURLServiceChanged() override;
  void OnTemplateURLServiceShuttingDown() override;
  void Refresh();
  bool PrivateManaged() const;

  PrefChangeRegistrar private_default_;
  base::ScopedObservation<TemplateURLService, TemplateURLServiceObserver>
      service_{this};
  base::CallbackListSubscription loaded_;
  std::unique_ptr<search_engines::SearchEngineSettingsDataProvider> provider_;
  base::RepeatingClosure changed_;
  base::DictValue choices_;
  base::DictValue private_choices_;
};

}  // namespace wayfinch
#endif

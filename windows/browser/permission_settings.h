// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_PERMISSION_SETTINGS_H_
#define WAYFINCH_PERMISSION_SETTINGS_H_

#include <string_view>

#include "base/functional/callback.h"
#include "base/memory/scoped_refptr.h"
#include "base/scoped_observation.h"
#include "base/values.h"
#include "chrome/browser/profiles/profile_observer.h"
#include "components/content_settings/core/browser/content_settings_observer.h"
#include "components/content_settings/core/browser/content_settings_type_set.h"
#include "components/prefs/pref_change_registrar.h"

class ContentSettingsPattern;
class HostContentSettingsMap;
class Profile;

namespace wayfinch {

// Default site permissions for a regular profile. Values are always read from
// the live settings map. Per-site exceptions are never read, changed or
// reported.
class PermissionSettings : public content_settings::Observer,
                           public ProfileObserver {
 public:
  PermissionSettings();
  PermissionSettings(const PermissionSettings&) = delete;
  PermissionSettings& operator=(const PermissionSettings&) = delete;
  ~PermissionSettings() override;
  // Does nothing unless |profile| is a regular profile.
  void Observe(::Profile* profile, base::RepeatingClosure changed);
  void Reset();
  void AddTo(base::DictValue& state) const;
  // Accepts only "ask" and "block". The caller checks the user gesture.
  bool Choose(std::string_view key, std::string_view value);

 private:
  using content_settings::Observer::OnContentSettingChanged;
  void OnContentSettingChanged(const ContentSettingsPattern& primary,
                               const ContentSettingsPattern& secondary,
                               ContentSettingsTypeSet types) override;
  void OnProfileWillBeDestroyed(::Profile* profile) override;

  // Keeps the map alive until |settings_| has stopped observing it.
  scoped_refptr<HostContentSettingsMap> map_;
  base::ScopedObservation<HostContentSettingsMap, content_settings::Observer>
      settings_{this};
  base::ScopedObservation<::Profile, ProfileObserver> profile_{this};
  PrefChangeRegistrar policies_;
  base::RepeatingClosure changed_;
};

}  // namespace wayfinch
#endif

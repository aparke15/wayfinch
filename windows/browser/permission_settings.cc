// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/permission_settings.h"

#include <algorithm>
#include <optional>
#include <utility>
#include <variant>

#include "base/feature_list.h"
#include "chrome/browser/content_settings/host_content_settings_map_factory.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/common/pref_names.h"
#include "components/content_settings/core/browser/host_content_settings_map.h"
#include "components/content_settings/core/browser/permission_settings_info.h"
#include "components/content_settings/core/browser/permission_settings_registry.h"
#include "components/content_settings/core/browser/website_settings_info.h"
#include "components/content_settings/core/common/content_settings.h"
#include "components/content_settings/core/common/content_settings_pattern.h"
#include "components/content_settings/core/common/content_settings_types.h"
#include "components/content_settings/core/common/content_settings_utils.h"
#include "components/content_settings/core/common/pref_names.h"
#include "components/prefs/pref_service.h"
#include "services/network/public/cpp/features.h"

namespace wayfinch {
namespace {

constexpr struct Permission {
  std::string_view key;
  ContentSettingsType type;
  // A policy outside the settings map that can block the device everywhere.
  const char* capture = nullptr;
  bool local_network = false;
} kPermissions[] = {
    {"camera", ContentSettingsType::MEDIASTREAM_CAMERA,
     prefs::kVideoCaptureAllowed},
    {"microphone", ContentSettingsType::MEDIASTREAM_MIC,
     prefs::kAudioCaptureAllowed},
    {"location", ContentSettingsType::GEOLOCATION},
    {"notifications", ContentSettingsType::NOTIFICATIONS},
    {"localNetwork", ContentSettingsType::LOCAL_NETWORK, nullptr, true},
    {"loopback", ContentSettingsType::LOOPBACK_NETWORK, nullptr, true},
};

ContentSettingsType LiveType(const Permission& permission) {
  // Approximate location moves this permission to a type with its own format.
  return permission.type == ContentSettingsType::GEOLOCATION
             ? content_settings::GeolocationContentSettingsType()
             : permission.type;
}

// In warning mode, or when a policy opts out, the browser reports local
// network requests but does not enforce these permissions.
bool EnforcesLocalNetwork(const PrefService& prefs) {
  constexpr auto& kOptOut =
      prefs::kManagedLocalNetworkAccessRestrictionsTemporaryOptOut;
  return base::FeatureList::IsEnabled(
             network::features::kLocalNetworkAccessChecks) &&
         !network::features::kLocalNetworkAccessChecksWarn.Get() &&
         !(prefs.FindPreference(kOptOut) && prefs.GetBoolean(kOptOut));
}

const char* Name(const PermissionSetting& setting) {
  if (const auto* location = std::get_if<GeolocationSetting>(&setting)) {
    if (location->approximate != location->precise ||
        !IsValidPermissionOption(location->precise)) {
      return "custom";
    }
    return Name(content_settings::ToContentSetting(location->precise));
  }
  switch (std::get<ContentSetting>(setting)) {
    case CONTENT_SETTING_ASK:
      return "ask";
    case CONTENT_SETTING_BLOCK:
      return "block";
    case CONTENT_SETTING_ALLOW:
      return "allow";
    default:
      return "custom";
  }
}

struct Current {
  const char* value;
  bool editable;
};

// Returns nothing when this browser cannot apply the permission.
std::optional<Current> Read(const HostContentSettingsMap& map,
                            const PrefService& prefs,
                            const Permission& permission) {
  const auto type = LiveType(permission);
  const auto* info =
      content_settings::PermissionSettingsRegistry::GetInstance()->Get(type);
  if (!info || (permission.local_network && !EnforcesLocalNetwork(prefs))) {
    return std::nullopt;
  }
  if (permission.capture && !prefs.GetBoolean(permission.capture)) {
    return Current{"block", false};
  }
  auto provider = content_settings::ProviderType::kNone;
  const auto setting = map.GetDefaultPermissionSetting(type, &provider);
  // Any other provider is a policy, extension or supervisor that overrides the
  // user's default. A write would succeed but have no effect.
  return Current{
      Name(setting),
      provider == content_settings::ProviderType::kDefaultProvider &&
          prefs.IsUserModifiablePreference(
              info->website_settings_info()->default_value_pref_name())};
}

}  // namespace

PermissionSettings::PermissionSettings() = default;
PermissionSettings::~PermissionSettings() {
  Reset();
}

void PermissionSettings::Observe(::Profile* profile,
                                 base::RepeatingClosure changed) {
  Reset();
  if (!profile || !profile->IsRegularProfile()) {
    return;
  }
  map_ = HostContentSettingsMapFactory::GetForProfile(profile);
  if (!map_) {
    return;
  }
  changed_ = std::move(changed);
  settings_.Observe(map_.get());
  profile_.Observe(profile);
  policies_.Init(profile->GetPrefs());
  // The settings map does not report these policies.
  for (const char* pref :
       {prefs::kVideoCaptureAllowed, prefs::kAudioCaptureAllowed,
        prefs::kManagedLocalNetworkAccessRestrictionsTemporaryOptOut}) {
    if (profile->GetPrefs()->FindPreference(pref)) {
      policies_.Add(pref, changed_);
    }
  }
}

void PermissionSettings::Reset() {
  policies_.Reset();
  profile_.Reset();
  settings_.Reset();
  map_.reset();
  changed_.Reset();
}

void PermissionSettings::OnContentSettingChanged(
    const ContentSettingsPattern& primary,
    const ContentSettingsPattern& secondary,
    ContentSettingsTypeSet types) {
  // A specific site means that only an exception changed. Broad changes can
  // arrive with either wildcard or empty patterns.
  if ((primary.IsValid() && primary != ContentSettingsPattern::Wildcard()) ||
      (secondary.IsValid() &&
       secondary != ContentSettingsPattern::Wildcard()) ||
      std::ranges::none_of(kPermissions, [&](const auto& permission) {
        return types.Contains(LiveType(permission));
      })) {
    return;
  }
  // The callback may reset this object.
  auto changed = changed_;
  changed.Run();
}

void PermissionSettings::OnProfileWillBeDestroyed(::Profile* profile) {
  Reset();
}

void PermissionSettings::AddTo(base::DictValue& state) const {
  if (!map_) {
    return;
  }
  for (const auto& permission : kPermissions) {
    if (const auto current = Read(*map_, *policies_.prefs(), permission)) {
      state.Set(permission.key, base::DictValue()
                                    .Set("value", current->value)
                                    .Set("editable", current->editable));
    }
  }
}

bool PermissionSettings::Choose(std::string_view key, std::string_view value) {
  // Never grant access to every site from here.
  if (!map_ || (value != "ask" && value != "block")) {
    return false;
  }
  const auto* permission =
      std::ranges::find(kPermissions, key, &Permission::key);
  if (permission == std::ranges::end(kPermissions)) {
    return false;
  }
  // Setting a default notifies observers, which may reset this object.
  const auto map = map_;
  const PrefService& prefs = *policies_.prefs();
  const auto current = Read(*map, prefs, *permission);
  if (!current || !current->editable) {
    return false;
  }
  if (value == current->value) {
    return true;
  }
  const auto type = LiveType(*permission);
  const auto& delegate =
      content_settings::PermissionSettingsRegistry::GetInstance()
          ->Get(type)
          ->delegate();
  const auto setting = delegate.ToPermissionSetting(
      value == "ask" ? CONTENT_SETTING_ASK : CONTENT_SETTING_BLOCK);
  if (!delegate.IsDefaultSettingValid(setting)) {
    return false;
  }
  // This replaces only the wildcard default. Site exceptions are stored
  // separately and keep taking precedence.
  map->SetDefaultPermissionSetting(type, setting);
  const auto stored = Read(*map, prefs, *permission);
  return stored && value == stored->value;
}

}  // namespace wayfinch

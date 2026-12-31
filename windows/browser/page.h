// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_PAGE_H_
#define WAYFINCH_PAGE_H_

#include <memory>

#include "base/memory/weak_ptr.h"
#include "base/values.h"

namespace content {
class BrowserContext;
class WebUI;
class WebUIController;
class WebUIMessageHandler;
}  // namespace content

namespace wayfinch {
class Profile;
inline constexpr char kFeaturesHost[] = "wayfinch";
inline constexpr char kHomeHost[] = "newtab";
inline constexpr char kSettingsHost[] = "wayfinch-settings";
enum class Surface { kHome, kFeatures, kSettings, kPrivate };
bool IsNewTabController(content::WebUIController& controller);
bool IsPrivateNewTabController(content::WebUIController& controller);
bool IsOrdinaryPrivate(content::BrowserContext* context);
bool AllowsPrivateWindows(content::WebUI* ui);
std::unique_ptr<content::WebUIController> CreatePrivateNewTab(
    content::WebUI* ui);

// Only the current, primary, trusted document may issue commands. A change
// also consumes a transient activation, so scripts cannot replay a click.
bool TrustedDocument(content::WebUI* ui,
                     const char* host,
                     bool require_gesture);
base::WeakPtr<Profile> TrustedProfile(content::WebUI* ui,
                                      const char* host,
                                      bool require_gesture);
// Accept just the field the user changed. The profile worker merges it with
// the latest saved choice, which may be newer than this page's copy.
base::DictValue AppearanceChange(const base::ListValue& args);
void ServePage(content::WebUI* ui, Surface surface);
std::unique_ptr<content::WebUIMessageHandler> MakeSettingsHandler();
}  // namespace wayfinch
#endif

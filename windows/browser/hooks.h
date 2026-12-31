// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_HOOKS_H_
#define WAYFINCH_HOOKS_H_

class GURL;
namespace content {
class BrowserContext;
class WebContents;
class WebUI;
class WebUIConfigMap;
class WebUIController;
}  // namespace content
namespace net {
class IsolationInfo;
}
namespace network {
class URLLoaderFactoryBuilder;
}

namespace wayfinch {
inline constexpr char kShowFeaturesButton[] = "wayfinch.show_features_button";
inline constexpr char kWindowColors[] = "wayfinch.window_colors";
inline constexpr char kSettingsURL[] = "chrome://wayfinch-settings/";
inline constexpr char kFeaturesURL[] = "chrome://wayfinch/";

void RegisterPages(content::WebUIConfigMap& map);
// Special browser-owned profiles can report themselves as regular.
bool IsUserProfile(content::BrowserContext* context);
// Presentation only. The Shields panel does not apply to our local pages.
bool OwnsDocument(content::WebContents* contents);
// Only the committed Wayfinch Settings and Features documents own the label.
bool OwnsLocation(content::WebContents* contents, const GURL& displayed_url);
// Called by the upstream factory, which takes ownership of the controller.
content::WebUIController* CreateNewTab(content::WebUI* ui);
// The browser menu can revoke recording without exposing new ways to start it.
bool IsRecording(content::BrowserContext* context);
void StopRecording(content::BrowserContext* context);
void MaybeFilter(content::BrowserContext* context,
                 const net::IsolationInfo& isolation,
                 network::URLLoaderFactoryBuilder& builder);
}  // namespace wayfinch
#endif

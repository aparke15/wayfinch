// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_TOOLBAR_THEME_H_
#define WAYFINCH_TOOLBAR_THEME_H_

#include <string_view>

class Profile;
struct SkRect;
namespace gfx {
class Canvas;
}
namespace ui {
struct ColorProviderKey;
class ImageModel;
}  // namespace ui
namespace views {
class Widget;
}

namespace wayfinch {

// The empty model keeps the upstream icon, including for special profiles.
ui::ImageModel TabMark(::Profile& profile, std::string_view host);
void PaintActiveTab(const views::Widget* widget,
                    gfx::Canvas& canvas,
                    const SkRect& bounds,
                    bool vertical,
                    bool mirrored);
ui::ImageModel LocationMark(const views::Widget& widget, int size);
std::string_view WindowPalette(const ::Profile& profile);

// Store the last profile choice on this window. No profile I/O on a paint path.
void SetWindowTheme(views::Widget& widget,
                    ::Profile& profile,
                    std::string_view palette,
                    std::string_view mode,
                    bool enabled);

void ApplyWindowTheme(const views::Widget& widget,
                      ::Profile& profile,
                      ui::ColorProviderKey& key);

// Keep the address bar and suggestions of a private, guest or Tor window
// readable in a Windows contrast theme. Takes no profile, so it cannot apply
// the regular appearance.
void ApplyPrivateContrast(ui::ColorProviderKey& key);

}  // namespace wayfinch
#endif

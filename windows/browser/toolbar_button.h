// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_TOOLBAR_BUTTON_H_
#define WAYFINCH_TOOLBAR_BUTTON_H_

#include <array>
#include <memory>

class BrowserWindowInterface;
namespace views {
class View;
}

namespace wayfinch {
// Both buttons belong to the toolbar. Only the shortcut is optional.
std::array<std::unique_ptr<views::View>, 2> CreateToolbarButtons(
    BrowserWindowInterface* browser);
}  // namespace wayfinch
#endif

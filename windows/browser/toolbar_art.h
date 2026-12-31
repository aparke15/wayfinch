// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_TOOLBAR_ART_H_
#define WAYFINCH_TOOLBAR_ART_H_

#include <string_view>

#include "ui/gfx/image/image_skia.h"

namespace wayfinch {
// The Wayfinch mark in a square of |size| DIPs, sharp at every display scale.
// |palette| is a saved name such as "Iris". An unknown one uses Saffron.
// |recording| adds a red dot. Callers must also convey it in accessible text.
gfx::ImageSkia ToolbarMark(int size,
                           std::string_view palette,
                           bool dark,
                           bool recording);
}  // namespace wayfinch
#endif

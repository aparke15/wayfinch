// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/toolbar_art.h"

#include "cc/paint/paint_flags.h"
#include "third_party/skia/include/core/SkColor.h"
#include "third_party/skia/include/core/SkPath.h"
#include "third_party/skia/include/core/SkPathBuilder.h"
#include "ui/gfx/canvas.h"
#include "ui/gfx/geometry/point_f.h"
#include "ui/gfx/geometry/size.h"
#include "ui/gfx/image/canvas_image_source.h"
#include "wayfinch/toolbar_colors.h"

namespace wayfinch {
namespace {

// The brand artwork's square view box.
constexpr float kViewBox = 256;
// The favicon's larger eye. The full-size mark's 11.6 is lost at 16 to 20 DIPs.
constexpr float kEyeRadius = 14.6f;

constexpr gfx::PointF kDotCenter(196, 196);
constexpr float kDotRadius = 44;
constexpr float kKeylineRadius = 60;
constexpr SkColor kDotLight = 0xFFD3202F;
constexpr SkColor kDotDark = 0xFFFF6B6B;

const ToolbarColors& FindColors(std::string_view name, bool dark) {
  for (const auto& palette : kToolbarPalettes) {
    if (palette.name == name) {
      return dark ? palette.dark : palette.light;
    }
  }
  return dark ? kToolbarPalettes[0].dark : kToolbarPalettes[0].light;
}

class MarkSource : public gfx::CanvasImageSource {
 public:
  MarkSource(int size, const ToolbarColors& colors, bool dark, bool recording)
      : CanvasImageSource(gfx::Size(size, size)),
        colors_(colors),
        dark_(dark),
        recording_(recording) {}

  // Draw vectors at fractional scales such as 125% instead of resampling.
  bool HasRepresentationAtAllScales() const override { return true; }

  // toolbar_art.py checks that these shapes still match every brand mark.
  void Draw(gfx::Canvas* canvas) override {
    const float scale = size().width() / kViewBox;
    canvas->Scale(scale, scale);
    cc::PaintFlags flags;
    flags.setAntiAlias(true);

    flags.setColor(colors_.head);
    canvas->DrawPath(SkPathBuilder()
                         .moveTo(26, 74)
                         .arcTo({108, 108}, 0, SkPathBuilder::kSmall_ArcSize,
                                SkPathDirection::kCW, {184, 43})
                         .lineTo(202, 59)
                         .lineTo(192, 100)
                         .cubicTo(218, 122, 225, 148, 212, 185)
                         .arcTo({108, 108}, 0, SkPathBuilder::kSmall_ArcSize,
                                SkPathDirection::kCW, {26, 74})
                         .close()
                         .detach(),
                     flags);

    flags.setColor(colors_.wing);
    canvas->DrawPath(SkPathBuilder()
                         .moveTo(26, 74)
                         .cubicTo(58, 162, 136, 208, 212, 185)
                         .arcTo({108, 108}, 0, SkPathBuilder::kSmall_ArcSize,
                                SkPathDirection::kCW, {26, 74})
                         .close()
                         .detach(),
                     flags);

    flags.setColor(colors_.detail);
    canvas->DrawPath(SkPathBuilder()
                         .moveTo(26, 74)
                         .cubicTo(53, 136, 127, 187, 212, 185)
                         .cubicTo(136, 215, 40, 160, 26, 74)
                         .close()
                         .detach(),
                     flags);

    flags.setColor(colors_.accent);
    canvas->DrawPath(SkPathBuilder()
                         .moveTo(155, 57)
                         .lineTo(244, 14)
                         .lineTo(192, 100)
                         .lineTo(188, 71)
                         .close()
                         .detach(),
                     flags);

    flags.setColor(colors_.detail);
    canvas->DrawCircle(gfx::PointF(132, 77), kEyeRadius, flags);

    if (recording_) {
      // The keyline separates the dot from the mark in every palette.
      canvas->DrawCircle(kDotCenter, kKeylineRadius, flags);
      flags.setColor(dark_ ? kDotDark : kDotLight);
      canvas->DrawCircle(kDotCenter, kDotRadius, flags);
    }
  }

 private:
  const ToolbarColors colors_;
  const bool dark_;
  const bool recording_;
};

}  // namespace

gfx::ImageSkia ToolbarMark(int size,
                           std::string_view palette,
                           bool dark,
                           bool recording) {
  return gfx::CanvasImageSource::MakeImageSkia<MarkSource>(
      size, FindColors(palette, dark), dark, recording);
}
}  // namespace wayfinch

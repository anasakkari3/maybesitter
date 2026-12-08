#!/usr/bin/env bash
# Regenerates every brand image the app ships from the approved identity PDF
# (2026-12; provenance in src/design/brand-2026-12.source.json).
#
#   scripts/generate-brand-assets.sh /path/to/MaybeSitter_Brand_Identity.pdf
#
# The PDF is NOT committed: its business-card page carries personal contact
# details and this repository is public. Only the images below are.
#
# Needs poppler (pdfimages) and ImageMagick 7 (magick).
set -euo pipefail

PDF="${1:?usage: $0 <MaybeSitter_Brand_Identity.pdf>}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ASSETS="$HERE/assets"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

EXPECTED_SHA=b44ed8203bac55c30da9f3e9acd0e8d134357421c01373e38977a58cfc10f12b
ACTUAL_SHA="$(shasum -a 256 "$PDF" | cut -d' ' -f1)"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "warning: $PDF is not the approved identity ($ACTUAL_SHA); update brand-2026-12.source.json if it is a new approval" >&2
fi

# Brand colours (src/theme/tokens.ts, brandCore / brandScale).
MIDNIGHT='#0B102B'
MIDNIGHT_820='#151B3C'
LILAC_25='#F7F6FF'
LILAC='#E9E7FF'

# 1. The mark: page 2's image joined with its own soft mask, so the edge is
#    the designer's transparency and not a cut-out from a screenshot.
pdfimages -png -f 2 -l 2 "$PDF" "$WORK/m" 2>/dev/null
magick "$WORK/m-000.png" "$WORK/m-001.png" -alpha off -compose CopyOpacity -composite \
  -trim +repage "$WORK/mark.png"

mkdir -p "$ASSETS/brand"
# In-app mark (BrandMark): 128 pt wide at 1x/2x/3x. Aspect 2000:1661.
magick "$WORK/mark.png" -filter Lanczos -resize 128x "$ASSETS/brand/mark.png"
magick "$WORK/mark.png" -filter Lanczos -resize 256x "$ASSETS/brand/mark@2x.png"
magick "$WORK/mark.png" -filter Lanczos -resize 384x "$ASSETS/brand/mark@3x.png"

# A square canvas of size $1 with the mark $2 px wide in its centre, on ground $3.
place() {
  local size="$1" width="$2" ground="$3" out="$4"
  magick -size "${size}x${size}" "$ground" \
    \( "$WORK/mark.png" -filter Lanczos -resize "${width}x" \) \
    -gravity center -compose over -composite "$out"
}

# 2. iOS app icon, light: the mark on Cloud Lilac washing up to near-white.
#    Opaque (an alpha channel in the light icon is an App Store rejection).
place 1024 700 "gradient:$LILAC_25-$LILAC" "$WORK/icon.png"
magick "$WORK/icon.png" -alpha off "$ASSETS/icon.png"

# 3. iOS app icon, dark: the same mark on Midnight (identity p.9, "on any
#    background"), opaque for the same reason the splash is.
place 1024 700 "gradient:$MIDNIGHT_820-$MIDNIGHT" "$WORK/icon-dark.png"
magick "$WORK/icon-dark.png" -alpha off "$ASSETS/icon-dark.png"

# 4. iOS tinted: greyscale, the mark lifted well above a black ground, since
#    iOS maps luminance to its tint and anything that must read has to be lighter.
magick "$WORK/mark.png" -filter Lanczos -resize 700x -colorspace Gray -channel RGB -level 0%,70% -evaluate add 25% +channel "$WORK/mark-grey.png"
magick -size 1024x1024 xc:black "$WORK/mark-grey.png" -gravity center -compose over -composite \
  -colorspace Gray -alpha off -define png:color-type=2 "$ASSETS/icon-tinted.png"

# 5. Android adaptive icon (512 canvas). The mark fits the 66/108 safe circle:
#    its diagonal (1.56 x its height) stays inside 61 % of the canvas.
place 512 236 "xc:none" "$ASSETS/android-icon-foreground.png"
magick -size 512x512 "gradient:$LILAC_25-$LILAC" -alpha off "$ASSETS/android-icon-background.png"
# Monochrome: the mark's silhouette, white on transparency (Android tints it).
magick "$WORK/mark.png" -filter Lanczos -resize 200x -alpha extract \
  \( +clone -fill white -colorize 100 \) +swap -compose CopyOpacity -composite "$WORK/mono.png"
magick -size 432x432 xc:none "$WORK/mono.png" -gravity center -compose over -composite "$ASSETS/android-icon-monochrome.png"

# 6. Launch screen: the mark alone on transparency; the ground is Midnight in
#    app.config.ts. 768 canvas (3x of the 200 pt it is drawn at, plus margin).
place 768 615 "xc:none" "$ASSETS/splash-icon.png"

# 7. Web favicon (the frozen legacy surface still references one).
place 48 42 "xc:none" "$ASSETS/favicon.png"

# Strip ancillary chunks so a rebuild from the same PDF is byte-stable.
for f in "$ASSETS"/brand/mark*.png "$ASSETS"/icon*.png "$ASSETS"/android-icon-*.png "$ASSETS"/splash-icon.png "$ASSETS"/favicon.png; do
  magick "$f" -strip -depth 8 -define png:compression-level=9 -define png:compression-filter=5 "$f"
done
echo "brand assets written to $ASSETS"

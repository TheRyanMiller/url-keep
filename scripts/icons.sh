#!/bin/bash
# Export the brand kit and app icons after editing the logo. Requires ImageMagick 7.
set -euo pipefail
cd "$(dirname "$0")/.."
logo=apps/web/public/url-keep-logo.svg
kit=dist/brand
mkdir -p "$kit"

magick -background none -density 576 "MSVG:$logo" -resize 1000x -strip PNG32:apps/ios/Shared/url-keep-logo.png

# The globe occupies the first 100 x 100 units of the lockup.
globe() {
  echo "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"$1\" fill=\"#111\">"
  echo '<title>URL Keep</title>'
  if [[ $1 != "0 0 100 100" ]]; then
    echo '<circle cx="50" cy="50" r="53" fill="white"/>'
  fi
  sed -n '/<g id="globe">/,/<\/g>/p' "$logo"
  echo '</svg>'
}

# The iPhone share sheet's save moment: the globe without its bookmark, and the bookmark that slips into it.
moment() {
  { echo '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="#111">'; cat; echo '</svg>'; } |
    magick -background none -density 1152 MSVG:- -resize 300x -strip "PNG32:apps/ios/Share/url-keep-$1.png"
}
sed -n '/<g id="globe">/,/<\/g>/p' "$logo" | grep -v 'id="bookmark"' | moment globe
grep 'id="bookmark"' "$logo" | moment bookmark

cp "$logo" "$kit/url-keep-logo.svg"
globe "0 0 100 100" > "$kit/url-keep-icon.svg"
for asset in logo icon; do
  file="$kit/url-keep-$asset"
  sed 's/fill="#111"/fill="#fff"/' "$file.svg" > "$file-white.svg"
  for variant in "$file" "$file-white"; do
    magick -background none -density 1152 "MSVG:$variant.svg" -resize x1024 -strip "PNG32:$variant.png"
  done
done

# A thin white rim keeps the favicon and toolbar icon legible on dark backgrounds.
for size in 16 32 48 128; do
  globe "-3 -3 106 106" | magick -background none -density 768 MSVG:- -resize "${size}x" \
    -strip "PNG32:apps/web/public/icons/icon-$size.png"
done

# Opaque white tile with space for the home screen mask.
globe "-18 -18 136 136" | magick -background white -density 1536 MSVG:- -strip \
  \( +clone -resize 192x -write PNG24:apps/web/public/icons/icon-192.png +delete \) \
  \( +clone -resize 512x -write PNG24:apps/web/public/icons/icon-512.png +delete \) \
  -resize 1024x PNG24:apps/ios/App/Assets.xcassets/AppIcon.appiconset/Icon.png
cp apps/ios/App/Assets.xcassets/AppIcon.appiconset/Icon.png apps/ios/App/Assets.xcassets/Cover.imageset/Cover.png

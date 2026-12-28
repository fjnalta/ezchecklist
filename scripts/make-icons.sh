#!/bin/sh
# Regenerates the app icons from public/img/logo.svg (needs rsvg-convert and ImageMagick).
set -eu
cd "$(dirname "$0")/.."
logo=public/img/logo.svg
out=public/icons
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# icon <size> <logo height> <background> <file>
icon() {
    rsvg-convert -h "$2" --keep-aspect-ratio "$logo" -o "$tmp/logo.png"
    magick -size "$1x$1" "xc:$3" "$tmp/logo.png" -gravity center -composite -strip -define png:color-type=6 "$out/$4"
}

icon 192 184 none icon-192.png
icon 512 492 none icon-512.png
# Maskable icons may be cropped to a circle, so the logo stays inside the safe zone.
icon 192 124 '#f2f2f2' icon-maskable-192.png
icon 512 330 '#f2f2f2' icon-maskable-512.png
# iOS does not support transparency and rounds the corners itself.
icon 180 146 '#f2f2f2' apple-touch-icon.png
for s in 16 32 48; do rsvg-convert -h "$s" --keep-aspect-ratio "$logo" -o "$tmp/f.png"; magick -size "${s}x$s" xc:none "$tmp/f.png" -gravity center -composite "$tmp/$s.png"; done
magick "$tmp/16.png" "$tmp/32.png" "$tmp/48.png" public/favicon.ico

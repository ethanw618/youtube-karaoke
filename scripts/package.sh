#!/bin/sh
# Builds the installable extension: dist/youtube-karaoke.zip, unzipping to a youtube-karaoke/ folder
# with only what Chrome loads (manifest, src, vendor) and the licence, from the committed files.
# Run: sh scripts/package.sh [commit]   (default: HEAD)
set -e
cd "$(dirname "$0")/.."
mkdir -p dist
git archive --format=zip --prefix=youtube-karaoke/ -o dist/youtube-karaoke.zip "${1:-HEAD}" manifest.json src vendor LICENSE
echo "dist/youtube-karaoke.zip"

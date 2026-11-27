#!/bin/zsh -il
# macOS: double-click to set up the karaoke panel's "Start phone queue" button (once).
cd "${0:A:h}/.." || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js isn't installed: get it from https://nodejs.org, then double-click this again."
else
  node party/install.mjs
fi
echo
read -k1 "?Press any key to close this window…"

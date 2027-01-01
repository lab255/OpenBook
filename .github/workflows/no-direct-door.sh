#!/usr/bin/env bash
# Usage: no-direct-door.sh <folder with the built app> [<folder with the built page>]
# Fails if the app was built with the `direct-door` feature (src-tauri/src/direct), or its page
# with VITE_OPENBOOK_DIRECT_DOOR. Fails as well if there is nothing to look at.
set -euo pipefail

app=
# Cargo's name for it, and the one that Tauri gives it.
for name in openbook-app openbook-app.exe OpenBook OpenBook.exe; do
  if [ ! -f "$1/$name" ]; then continue; fi
  app="$1/$name"
  if LC_ALL=C grep -aqF 'openbook-direct-door-is-part-of-this-app' "$app"; then
    echo "::error::$app has the door for other computers"
    exit 1
  fi
done
if [ -z "$app" ]; then echo "::error::No app in $1"; exit 1; fi

if [ $# -gt 1 ]; then
  if [ ! -d "$2/assets" ]; then echo "::error::No page in $2"; exit 1; fi
  if grep -rqF 'direct_request' "$2"; then
    echo "::error::$2 has the way to other computers"
    exit 1
  fi
fi
echo "No door for other computers in $app${2:+ and $2}"

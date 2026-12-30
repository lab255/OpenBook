#!/usr/bin/env bash
# Installs the system packages that Playwright's browsers need, through linux-packages.sh:
#   browser-packages.sh chromium|webkit...
#
# The installed Playwright knows the list. Its dry run asks apt-get what an installation would do,
# and the apt-get it finds here only notes the names.
#
# What the runner has already is not upgraded: WebKit's list would otherwise bring a new version of
# all compilers, half of its 199 MB.
#
# Normally this takes seconds. The first try is short, so that also the job with 4 minutes gets by
# when the runner's own server is slow and the next one is not.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
notes=$(mktemp -d)
cat > "$notes/apt-get" <<EOF
#!/bin/sh
if [ "\$1" = install ]; then printf '%s\n' "\$@" >> '$notes/asked'; fi
EOF
chmod +x "$notes/apt-get"
if ! PATH="$notes:$PATH" pnpm --filter @book.dev/web exec playwright install-deps --dry-run "$@" > "$notes/said"; then
  cat "$notes/said"
  exit 1
fi

if ! packages=$(grep -vE '^(install|-.*)$' "$notes/asked"); then
  echo "::error::Playwright did not ask apt-get for its packages. See browser-packages.sh."
  exit 1
fi
LIMITS="30 45 60 180" bash "$here/linux-packages.sh" --no-install-recommends --no-upgrade $packages

#!/usr/bin/env bash
# Installs Ubuntu packages on a GitHub runner, also when its package server is slow:
#   linux-packages.sh [options of apt-get install] <package>...
#
# Normally half a minute. The runner's own server (Azure's) was too slow for two releases on one
# day. apt goes on to the next server when one fails, but not when it is slow, so from the second
# try on only Ubuntu's own are asked. Whatever arrived is kept, and apt checks all of it against
# Ubuntu's signed lists, whichever server it came from.
#
# The release needs 11 MB of lists and 57 MB of packages. At 250 kB/s that takes 5 minutes, and a
# single later try is enough for it. At worst this script takes 19 minutes; the release job has 35
# and needs 13 for the rest.
#
# Only downloads are cut short and repeated: stopping an installation halfway would leave broken
# packages. There is no cache of packages: apt checks only the size of those it already has.
set -euo pipefail

net="-o Acquire::Retries=1 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 -o Acquire::Languages=none"
# Closed drivers. Nothing here needs them, and they are more than half of all lists.
sudo sed -i -E 's/ main restricted( |$)/ main\1/' /etc/apt/sources.list

lists=60 packages=90
for try in 1 2 3; do
  if [ "$try" = 2 ]; then
    lists=90 packages=270
    printf 'https://archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://security.ubuntu.com/ubuntu/\tpriority:2\n' |
      sudo tee /etc/apt/apt-mirrors.txt > /dev/null
    # That is where the runner's sources point to. In case they name a server themselves:
    sudo sed -i -E 's#http://[a-z0-9.-]*archive\.ubuntu\.com/#https://archive.ubuntu.com/#' /etc/apt/sources.list
  fi
  if sudo timeout -k 10 "$lists" apt-get $net update &&
    sudo timeout -k 10 "$packages" apt-get $net install -y --download-only "$@"; then
    sudo timeout -k 10 180 apt-get install -y --no-download "$@"
    exit 0
  fi
  echo "::warning::Try $try of 3 to download the Linux packages failed or took too long."
  if [ "$try" -lt 3 ]; then sleep 10; fi
done
echo "::error::The Linux packages could not be downloaded. Run this job again."
exit 1

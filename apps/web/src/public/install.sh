#!/bin/sh
# Installs Sooth on a Mac, or the newest version over the one that is there:
#
#   curl -fsSL https://sooth.seer.build/install.sh | sh
#
# Browsers mark what they download, and macOS stops a marked app that Apple hasn't checked. curl leaves no mark.
set -eu

app=/Applications/Sooth.app
download=https://github.com/kristofferremback/sooth/releases/latest/download/sooth.dmg

fail() {
  echo "$1" >&2
  exit 1
}

clean_up() {
  hdiutil detach -quiet "$folder/disk" 2> /dev/null || true
  # Whatever went wrong, the one that was there stays.
  if [ -e "$folder/old.app" ] && [ ! -e "$app" ] && ! mv "$folder/old.app" "$app"; then
    echo "The Sooth you had is in $folder/old.app" >&2
    return
  fi
  rm -rf "$folder" "$app.new"
}

is_open() { pgrep -qx Sooth; }

# It first saves what someone has just said.
quit() {
  pkill -TERM -x Sooth || true
  tries=0
  while is_open; do
    tries=$((tries + 1))
    [ "$tries" -le 30 ] || fail "Sooth is still open. Quit it from the menu bar and run this again."
    sleep 0.5
  done
}

main() {
  [ "$(uname -s)" = Darwin ] || fail "This is for Macs. For Linux, see https://sooth.seer.build/download"
  # A terminal that runs in Rosetta says that the Mac has an Intel chip.
  [ "$(sysctl -n hw.optional.arm64 2> /dev/null)" = 1 ] || fail "Sooth needs a Mac with an Apple chip (M1 or later)."
  [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 13 ] || fail "Sooth needs macOS 13 or later."

  folder=$(mktemp -d)
  trap clean_up EXIT
  trap 'exit 1' HUP INT TERM
  echo "Downloading Sooth"
  curl -fL --progress-bar -o "$folder/sooth.dmg" "$download"
  hdiutil attach -quiet -nobrowse -readonly -mountpoint "$folder/disk" "$folder/sooth.dmg"
  rm -rf "$app.new"
  ditto "$folder/disk/Sooth.app" "$app.new" || fail "Sooth couldn’t be copied to your Applications folder. That may take an
administrator of this Mac."

  if is_open; then quit; fi
  if [ -e "$app" ]; then
    mv "$app" "$folder/old.app" || fail "Your Mac doesn’t let this terminal replace apps. Allow it in System Settings,
under Privacy & Security > App Management, and run this again."
  fi
  mv "$app.new" "$app" || fail "Sooth couldn’t be put in your Applications folder."
  open "$app"
  echo "Sooth is in your Applications folder, and open."
}

# At the end, so that nothing runs when only a part of this arrives.
main

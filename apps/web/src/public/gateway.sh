#!/bin/sh
# Installs the Sooth gateway on Linux or a Mac, or the newest version over the one that is there:
#
#   curl -fsSL https://sooth.seer.build/gateway.sh | sh
#
# It is one file, ~/.local/bin/sooth-gateway. It keeps its settings in ~/.config/sooth-gateway.
set -eu

folder="$HOME/.local/bin"
gateway="$folder/sooth-gateway"

fail() {
  echo "$1" >&2
  exit 1
}

main() {
  case "$(uname -s)" in
    Linux)
      system=linux
      service="$HOME/.config/systemd/user/sooth-gateway.service"
      ;;
    Darwin)
      system=darwin
      service="$HOME/Library/LaunchAgents/build.seer.sooth-gateway.plist"
      ;;
    *) fail "The Sooth gateway is for Linux and Macs." ;;
  esac
  case "$(uname -m)" in
    x86_64) chip=x64 ;;
    arm64 | aarch64) chip=arm64 ;;
    *) fail "The Sooth gateway needs a 64-bit Intel, AMD or ARM computer." ;;
  esac
  # A terminal that runs in Rosetta says that the Mac has an Intel chip.
  [ "$(sysctl -n hw.optional.arm64 2> /dev/null)" != 1 ] || chip=arm64

  new=$(mktemp -d)
  trap 'rm -rf "$new" "$gateway.new"' EXIT
  trap 'exit 1' HUP INT TERM
  echo "Downloading the Sooth gateway"
  curl -fL --progress-bar -o "$new/gateway.tar.gz" \
    "https://github.com/kristofferremback/sooth/releases/latest/download/sooth-gateway-$system-$chip.tar.gz"
  tar -xzf "$new/gateway.tar.gz" -C "$new"
  mkdir -p "$folder"
  # The one that runs can't be written over, but another can take its name.
  mv "$new/sooth-gateway" "$gateway.new"
  mv "$gateway.new" "$gateway"

  if [ -e "$service" ]; then
    "$gateway" start
    echo "The gateway is up to date, and running."
    return
  fi
  command=sooth-gateway
  [ "$(command -v sooth-gateway)" = "$gateway" ] || command="$gateway"
  echo "The gateway is installed. Once your models are running, set it up with:

  $command setup"
}

# At the end, so that nothing runs when only a part of this arrives.
main

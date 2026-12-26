#!/bin/bash
# Installs the Willy Wozka Software Factory for the current user, without sudo.
#
#   WOZKA_HOME         the factory's folder, ~/.wozka when not set
#   WOZKA_RELEASE_URL  take the release from this folder or URL instead of GitHub
#
# Everything is inside main, so that a download that breaks off runs nothing.
set -euo pipefail

main() {
  local repository="https://github.com/dmarcelino/willy-wozka-software-factory"
  local system machine program
  system="$(uname -s)"
  machine="$(uname -m)"
  # The same platforms as in src/platform.ts.
  case "$system $machine" in
    "Darwin arm64") program="wozka-darwin-arm64" ;;
    "Linux x86_64") program="wozka-linux-x64" ;;
    "Linux aarch64") program="wozka-linux-arm64" ;;
    *) fail "this is $system on $machine. The factory runs on macOS on Apple silicon, Linux on x64, Linux on arm64." ;;
  esac
  if [ "$system" = "Linux" ]; then warn_about_distribution "/etc/os-release"; fi
  if [ "$program" = "wozka-linux-x64" ] && lacks_avx2 "/proc/cpuinfo"; then
    fail "this processor has no AVX2, which the factory's program for Linux on x64 needs. In a virtual machine, its settings can hide AVX2."
  fi

  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT

  local base version
  if [ -n "${WOZKA_RELEASE_URL:-}" ]; then
    base="${WOZKA_RELEASE_URL%/}"
  else
    # The version comes first, so that all files are of the same release.
    get "$repository/releases/latest/download/version.txt" "$work/version.txt"
    version="$(cat "$work/version.txt")"
    if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      fail "the latest release does not name its version."
    fi
    base="$repository/releases/download/v$version"
  fi

  echo "Getting the factory from $base"
  get "$base/checksums.txt" "$work/checksums.txt"
  local expected actual
  expected="$(awk -v name="$program" '$2 == name { print $1 }' "$work/checksums.txt")"
  if ! [[ "$expected" =~ ^[0-9a-f]{64}$ ]]; then
    fail "the release has no checksum for $program, so it was not used."
  fi
  get "$base/$program" "$work/$program"
  actual="$(sha256_of "$work/$program")"
  if [ "$actual" != "$expected" ]; then
    fail "$program is damaged or not the expected file. Expected SHA-256 $expected, got $actual."
  fi

  chmod 700 "$work/$program"
  if [ -n "${WOZKA_RELEASE_URL:-}" ]; then
    "$work/$program" install --from "$base"
  else
    "$work/$program" install
  fi
}

# Whether the system lists what the processor can do, without AVX2. The program would end with "Illegal instruction" there.
lacks_avx2() {
  if [ ! -r "$1" ]; then return 1; fi
  awk '$1 ~ /^flags:?$/ { listed = 1; for (i = 2; i <= NF; i++) if ($i == "avx2") found = 1 } END { exit !(listed && !found) }' "$1"
}

# Warns on any other Linux than the one the factory was tested on. The installation goes on.
warn_about_distribution() {
  local id version name
  id="$(value_in "$1" ID)"
  version="$(value_in "$1" VERSION_ID)"
  if [ "$id" = "ubuntu" ] && [[ "$version" =~ ^([0-9]{1,4})\.[0-9]+$ ]] && [ "${BASH_REMATCH[1]}" -ge 24 ]; then return; fi
  name="$(value_in "$1" PRETTY_NAME)"
  if [ -z "$name" ]; then name="${id:-a Linux without a name}${version:+ $version}"; fi
  echo "Warning: this is $name. The factory was tested on Ubuntu 24.04, not on this system." >&2
}

# The value of a key in a file like /etc/os-release. The file is made for a shell to run. This reads it as text, and
# leaves out what is not a plain character, because the value is shown.
value_in() {
  if [ ! -r "$1" ]; then return; fi
  awk -v key="$2" 'index($0, key "=") == 1 { print substr($0, length(key) + 2); exit }' "$1" | LC_ALL=C tr -cd ' -~' | sed -e "s/^[\"']//" -e "s/[\"']\$//"
}

# macOS has shasum. A Linux may have only sha256sum.
sha256_of() {
  if command -v shasum >/dev/null; then shasum -a 256 "$1"; else sha256sum "$1"; fi | awk '{ print $1 }'
}

get() {
  case "$1" in
    https://*) curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --output "$2" "$1" || fail "$1 could not be downloaded." ;;
    http://127.0.0.1:* | http://localhost:*) curl --fail --silent --show-error --output "$2" "$1" || fail "$1 could not be downloaded." ;;
    /*) cp "$1" "$2" || fail "$1 could not be read." ;;
    *) fail "$1 is neither an https address nor a full path." ;;
  esac
}

fail() {
  echo "Installation stopped: $1" >&2
  exit 1
}

main "$@"

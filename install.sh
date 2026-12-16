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
  local program="wozka-darwin-arm64"
  local system machine
  system="$(uname -s)"
  machine="$(uname -m)"
  if [ "$system" != "Darwin" ] || [ "$machine" != "arm64" ]; then
    fail "this is $system on $machine. The factory runs on macOS on Apple silicon (Darwin on arm64) only."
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
  actual="$(shasum -a 256 "$work/$program" | awk '{ print $1 }')"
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

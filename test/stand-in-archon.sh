#!/bin/bash
# Stands in for Archon in the tests. Understands only what the factory uses. The @...@ parts are
# filled in by test/stand-ins.ts. The "database" is a text file with the lines
#   schema=<number>   hold=<reason>   run=<id>|<workflow>|<status>
set -u
VERSION="@VERSION@"; COMMIT="@COMMIT@"; SCHEMA="@SCHEMA@"; TELEMETRY="@TELEMETRY@"; BREAK="@BREAK@"
db="$ARCHON_HOME/archon.db"
args=" $* "

fail() { printf '{"ok": false, "error": "%s"}\n' "$1"; exit 1; }

open_data() {
  mkdir -p "$ARCHON_HOME"
  [ -f "$db" ] || echo "schema=$SCHEMA" > "$db"
  local found; found="$(sed -n 's/^schema=//p' "$db")"
  [ "$found" -le "$SCHEMA" ] || fail "the data was changed by a newer version"
  if [ "$found" -lt "$SCHEMA" ]; then
    sed -i '' "s/^schema=.*/schema=$SCHEMA/" "$db"
    echo "left over from the newer database" > "$db-wal"
    echo "changed by the newer version" > "$ARCHON_HOME/config.yaml"
  fi
  case "$BREAK:$ARCHON_HOME" in
    live:*/archon-home | copy:*/copy) fail "cannot open the data" ;;
  esac
}

case "$1 ${2:-}" in
  "version ") printf 'Archon CLI v%s\n  Build: binary\n  Git commit: %s\n' "$VERSION" "${COMMIT:0:8}" ;;
  "telemetry status") printf 'Telemetry:   %s\n' "$TELEMETRY" ;;
  "hold list")
    open_data
    reason="$(sed -n 's/^hold=//p' "$db")"
    if [ -n "$reason" ]; then printf '{"holds": [{"id": "install", "reason": "%s"}]}\n' "$reason"; else echo '{"holds": []}'; fi ;;
  "hold set")
    open_data
    grep -q '^hold=' "$db" || echo "hold=$4" >> "$db"
    echo '{"alreadySet": false}' ;;
  "hold lift") open_data; sed -i '' '/^hold=/d' "$db"; echo '{"lifted": "hold"}' ;;
  "workflow runs")
    open_data
    [ ! -f "$ARCHON_HOME/unreadable-runs" ] || { echo "Something else entirely"; exit 0; }
    status=""; [ "${4:-}" = "--status" ] && status="$5"
    list=""; count=0
    while IFS='|' read -r id name state; do
      [ -n "$id" ] || continue
      [ -z "$status" ] || [ "$status" = "$state" ] || continue
      list="$list${list:+, }{\"id\": \"$id\", \"workflow_name\": \"$name\", \"status\": \"$state\"}"; count=$((count + 1))
    done <<< "$(sed -n 's/^run=//p' "$db")"
    printf '{"runs": [%s], "counts": {"%s": %d}}\n' "$list" "${status:-all}" "$count" ;;
  "workflow run")
    repo="$5"
    if [[ "$args" == *" --dry-run "* ]]; then
      provider="$(cat "$ARCHON_HOME/plugins/provider-version" 2>/dev/null)"
      [ "$provider" = "$VERSION" ] || fail "Provider 'claude' is installed at ${provider:-nothing} but this CLI is $VERSION"
      echo '{"outcome": "completed"}'
    else
      open_data
      [ "$BREAK" != "step" ] || { echo "run=1|$3|failed" >> "$db"; echo "the step failed"; exit 1; }
      echo "done" > "$repo/wozka-host-step.txt"; echo "run=1|$3|completed" >> "$db"
    fi ;;
  "home backup")
    [ -f "$db" ] || fail "There is no database"
    to="$4/backup-$$-$RANDOM"; mkdir -p "$to/files"
    cp "$db" "$to/archon.db"; files=""
    if [ -f "$ARCHON_HOME/config.yaml" ]; then
      cp "$ARCHON_HOME/config.yaml" "$to/files/"; files='{"name": "config.yaml", "stored": "config.yaml"}'
    fi
    printf '{"database": {"file": "archon.db"}, "files": [%s]}\n' "$files" > "$to/manifest.json"
    printf '{"ok": true, "path": "%s", "database": {"quickCheck": "ok"}}\n' "$to" ;;
  *) fail "The stand-in does not know: $*" ;;
esac

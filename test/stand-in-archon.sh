#!/bin/bash
# Stands in for Archon in the tests. Understands only what the factory uses. The @...@ parts are
# filled in by test/stand-ins.ts. The "database" is a text file with the lines
#   schema=<number>   hold=<reason>   run=<id>|<workflow>|<status>|<folder>|<pid>   project=<kind>|<key>|<folder>
# A project is made at a project's first run, as the real Archon makes it (e2e/engine.test.ts, "Archon's project
# folders"): workspaces/_local/<name>/ with a link `source` to a git folder, or workspaces/_folder/<name>/ without one for
# a folder run with --folder; <name> is the folder's name, with -2, -3 when it is taken.
# A run with --workflow-source runs in the foreground, as the engine starts it: it runs $ARCHON_HOME/steps/<workflow>
# in the folder, when there is one, and ends with the status in $ARCHON_HOME/final-status, when there is one. With
# $ARCHON_HOME/delay, it waits that many seconds before it lists the run, and says so with $ARCHON_HOME/started.
set -u
VERSION="@VERSION@"; COMMIT="@COMMIT@"; SCHEMA="@SCHEMA@"; TELEMETRY="@TELEMETRY@"; BREAK="@BREAK@"
db="$ARCHON_HOME/archon.db"
args=" $* "

fail() { printf '{"ok": false, "error": "%s"}\n' "$1"; exit 1; }

# Several runs write the database at the same time.
locked() {
  until mkdir "$db.lock" 2>/dev/null; do sleep 0.05; done
  "$@"; local code=$?
  rmdir "$db.lock"; return $code
}
# As `sed -i`, which GNU and macOS want in different ways. In one move, because others read the database meanwhile.
edit() { cp -p "$db" "$db.$$" && sed "$1" "$db" > "$db.$$" && mv -f "$db.$$" "$db"; }
add_run() { echo "run=$1|$2|$3|$4|$5" >> "$db"; }
set_status() { edit "s/^run=$1|\([^|]*\)|[^|]*|/run=$1|\1|$2|/"; }
field() { sed -n "s/^run=$1|//p" "$db" | cut -d'|' -f"$2"; }
add_project() {
  local folder="$1" kind="$2" owner name key n=1
  grep -q "^project=[^|]*|[^|]*|$folder\$" "$db" && return 0
  owner=_local; [ "$kind" = folder ] && owner=_folder
  name="$(basename "$folder")"; key="$owner/$name"
  while grep -q "^project=[^|]*|$key|" "$db"; do n=$((n + 1)); key="$owner/$name-$n"; done
  echo "project=$kind|$key|$folder" >> "$db"
  mkdir -p "$ARCHON_HOME/workspaces/$key/logs" "$ARCHON_HOME/workspaces/$key/artifacts/runs"
  [ "$kind" = folder ] || ln -s "$folder" "$ARCHON_HOME/workspaces/$key/source"
}

open_data() {
  mkdir -p "$ARCHON_HOME"
  [ -f "$db" ] || echo "schema=$SCHEMA" > "$db"
  local found; found="$(sed -n 's/^schema=//p' "$db")"
  [ "$found" -le "$SCHEMA" ] || fail "the data was changed by a newer version"
  if [ "$found" -lt "$SCHEMA" ]; then
    edit "s/^schema=.*/schema=$SCHEMA/"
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
  "hold lift") open_data; edit '/^hold=/d'; echo '{"lifted": "hold"}' ;;
  "workflow runs")
    open_data
    [ ! -f "$ARCHON_HOME/unreadable-runs" ] || { echo "Something else entirely"; exit 0; }
    status=""; [ "${4:-}" = "--status" ] && status="$5"
    list=""; count=0
    while IFS='|' read -r id name state folder pid; do
      [ -n "$id" ] || continue
      [ -z "$status" ] || [ "$status" = "$state" ] || continue
      owner="${pid:-null}"
      list="$list${list:+, }{\"id\": \"$id\", \"workflow_name\": \"$name\", \"status\": \"$state\", \"working_path\": \"$folder\", \"metadata\": {\"execution_owner\": {\"pid\": $owner}}}"; count=$((count + 1))
    done <<< "$(sed -n 's/^run=//p' "$db")"
    printf '{"runs": [%s], "counts": {"%s": %d}}\n' "$list" "${status:-all}" "$count" ;;
  "workflow run")
    repo="$5"
    if [[ "$args" == *" --workflow-source "* ]]; then
      open_data
      reason="$(sed -n 's/^hold=//p' "$db")"
      [ -z "$reason" ] || { echo "Archon is held for an update: $reason"; exit 1; }
      [ -f "$8/.archon/workflows/$3.yaml" ] || { echo "There is no workflow $3"; exit 1; }
      # As the real Archon: a folder that is no git repository only with --folder.
      [ -e "$repo/.git" ] || [[ "$args " == *" --folder "* ]] || { echo "Error: Not in a git repository."; exit 1; }
      id=""
      # Ended by a signal, Archon records the run as failed, and its steps end too.
      trap 'trap - INT TERM; [ -z "$id" ] || locked set_status "$id" failed; kill -KILL -- -$$' INT TERM
      # Archon takes a moment before the run is listed.
      if [ -f "$ARCHON_HOME/delay" ]; then touch "$ARCHON_HOME/started"; sleep "$(cat "$ARCHON_HOME/delay")"; fi
      kind=repo; [[ "$args " == *" --folder "* ]] && kind=folder
      locked add_project "$repo" "$kind"
      id="$(uuidgen | tr 'A-Z' 'a-z')"
      locked add_run "$id" "$3" running "$repo" "$$"
      code=0
      if [ -f "$ARCHON_HOME/steps/$3" ]; then
        (cd "$repo" && bash "$ARCHON_HOME/steps/$3") & wait $!; code=$?
      fi
      final=completed; [ "$code" = 0 ] || final=failed
      [ ! -f "$ARCHON_HOME/final-status" ] || final="$(cat "$ARCHON_HOME/final-status")"
      locked set_status "$id" "$final"
      echo "The run ended: $final"; exit "$code"
    elif [[ "$args" == *" --dry-run "* ]]; then
      provider="$(cat "$ARCHON_HOME/plugins/provider-version" 2>/dev/null)"
      [ "$provider" = "$VERSION" ] || fail "Provider 'claude' is installed at ${provider:-nothing} but this CLI is $VERSION"
      echo '{"outcome": "completed"}'
    else
      open_data
      [ "$BREAK" != "step" ] || { echo "run=1|$3|failed" >> "$db"; echo "the step failed"; exit 1; }
      echo "done" > "$repo/wozka-host-step.txt"; echo "run=1|$3|completed" >> "$db"
    fi ;;
  "project list")
    open_data
    list=""
    while IFS='|' read -r kind key folder; do
      [ -n "$kind" ] || continue
      list="$list${list:+, }{\"name\": \"$(basename "$key")\", \"kind\": \"$kind\", \"key\": \"$key\", \"default_cwd\": \"$folder\"}"
    done <<< "$(sed -n 's/^project=//p' "$db")"
    printf '{"projects": [%s]}\n' "$list" ;;
  "workflow get")
    open_data
    status="$(field "$3" 2)"
    [ -n "$status" ] || { printf '{"ok": false, "runId": "%s", "error": "not_found"}\n' "$3"; exit 1; }
    printf '{"id": "%s", "workflow_name": "%s", "status": "%s", "working_path": "%s"}\n' "$3" "$(field "$3" 1)" "$status" "$(field "$3" 3)" ;;
  "workflow cancel")
    # As Archon does for a run in the foreground of another process.
    printf '{"ok": false, "refusal": {"code": "foreground_owner", "message": "Run %s is executing in another live Archon process that cannot be stopped from here"}}\n' "$4"; exit 2 ;;
  "workflow abandon")
    open_data
    status="$(field "$3" 2)"
    case "$status" in
      running|pending) ;;
      *) printf '{"ok": false, "error": "The run is %s"}\n' "${status:-unknown}"; exit 1 ;;
    esac
    pid="$(field "$3" 4)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      printf '{"ok": false, "error": "Run %s is executing in another live Archon process"}\n' "$3"; exit 1
    fi
    locked set_status "$3" cancelled
    printf '{"ok": true, "runId": "%s", "status": "cancelled"}\n' "$3" ;;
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

#!/bin/bash
# Stands in for sbx in the tests. IT ISOLATES NOTHING: `exec` runs the command on this machine. Never
# conclude from it what a sandbox can or cannot reach. Understands only what the factory uses, and
# test/sbx-contract.ts holds that against the real sbx. The @...@ parts are filled in by test/stand-ins.ts.
# Every sandbox is a folder in STATE with the files `folder` and `status`, `blocked` when it was made with the
# block for everything, and its network log in `log-allowed` and `log-blocked`. `rules` and `settings` in STATE
# hold those of the machine, and `calls` every call. Changing a rule or a setting is not imitated.
set -u; export PATH=/usr/bin:/bin
STATE="@STATE@"; SERVICE="@SERVICE@"; SIGNEDIN="@SIGNEDIN@"; LEAKS="@LEAKS@"; BREAK="@BREAK@"

fail() { echo "error: $2" >&2; exit "$1"; }
unknown() { fail 1 "the stand-in for sbx does not know: $1"; }
need() { [ -d "$STATE/$1" ] || fail "${2:-1}" "sandbox '$1' not found"; }

entries() { [ ! -f "$1" ] || sort -u "$1" | sed 's/.*/{"host": "&"}/' | paste -s -d , -; }

command="${1:-}"; echo "$*" >> "$STATE/calls"; shift
case "$command" in
  version)
    [ "$*" = "--json" ] || unknown "version $*"
    if [ -f "$STATE/version-answer" ]; then cat "$STATE/version-answer"; exit "$(cat "$STATE/version-exit")"; fi
    printf '{"client": {"version": "v0.56.0"}, "server": {"state": "%s"}}\n' "$SERVICE" ;;
  diagnose)
    [ "$*" = "--json --no-input" ] || unknown "diagnose $*"
    daemon=pass; message=healthy; auth=pass; said=authenticated
    [ "$SIGNEDIN" = yes ] || { auth=fail; said="not signed in"; }
    [ "$SERVICE" = running ] || { daemon=fail; message="not reachable"; auth=skip; said="Skipped: Daemon failed"; }
    printf '{"checks": [{"id": "daemon", "name": "Daemon", "status": "%s", "message": "%s", "hint": ""}, ' "$daemon" "$message"
    printf '{"id": "authentication", "name": "Authentication", "status": "%s", "message": "%s", "hint": ""}]}\n' "$auth" "$said"
    [ "$daemon" = pass ] || exit 1 ;;
  create)
    [ "${1:-}" = shell ] || unknown "create ${1:-}"
    folder="${2:-}"; name=""; blocked=no; shift 2
    while [ $# -gt 0 ]; do
      case "$1" in
        --name) name="$2"; shift 2 ;;
        --skills) [ "$2" = off ] || unknown "--skills $2"; shift 2 ;;
        --static-mcp) [ "$2" = none ] || unknown "--static-mcp $2"; shift 2 ;;
        --deny-network) [ "$2" = "**" ] || unknown "--deny-network $2"; blocked=yes; shift 2 ;;
        --no-input | --no-progress) shift ;;
        *) unknown "$1" ;;
      esac
    done
    [ -n "$name" ] && [ -d "$folder" ] || unknown "create without a name or an existing folder"
    [ "$BREAK" != "slow create" ] || exec sleep 20
    [ "$BREAK" != create ] || fail 1 "the image could not be downloaded"
    [ ! -d "$STATE/$name" ] || fail 1 "sandbox '$name' already exists"
    mkdir "$STATE/$name"; echo "$folder" > "$STATE/$name/folder"; echo running > "$STATE/$name/status"
    [ $blocked = no ] || [ "$BREAK" = block ] || touch "$STATE/$name/blocked" ;;
  exec)
    [[ "${1:-}" != -* ]] || unknown "$1"
    need "$1" 125
    [ "$BREAK" != exec ] || fail 125 "the sandbox does not answer"
    if [ "$BREAK" = "first exec" ] && [ ! -f "$STATE/used" ]; then touch "$STATE/used"; fail 125 "the sandbox does not answer"; fi
    folder="$(cat "$STATE/$1/folder")"; echo running > "$STATE/$1/status"
    export LOG="$STATE/$1/log" LEAKS BREAK PATH="@PROGRAMS@:$PATH"; shift
    if [ "$LEAKS" != files ]; then
      # Names a file that does not exist in place of one outside the folder.
      words=()
      for word in "$@"; do
        case "$word" in "$folder" | "$folder"/*) ;; /*) word="/not-in-the-sandbox$word" ;; esac
        words+=("$word")
      done
      set -- "${words[@]}"
    fi
    type -P "$1" > /dev/null || { echo "executable file \`$1\` not found" >&2; exit 127; }
    cd "$folder" && exec "$@" ;;
  policy)
    rules="$(cat "$STATE/rules")"
    case "$*" in
      "ls --json") ;;
      "ls "*" --json")
        need "$2"
        [ ! -f "$STATE/$2/blocked" ] || rules="$rules${rules:+, }$(printf '{"id": "1", "scope": "sandbox:%s", "resource_type": "network", "decision": "deny", "resources": ["**"], "status": "active", "editable": true, "actions": ["net:connect:tcp", "net:connect:udp"]}' "$2")" ;;
      "log "*" --json --limit 0")
        need "$2"
        printf '{"allowed": [%s], "blocked": [%s]}\n' "$(entries "$STATE/$2/log-allowed")" "$(entries "$STATE/$2/log-blocked")"; exit ;;
      *) unknown "policy $*" ;;
    esac
    printf '{"rules": [%s]}\n' "$rules" ;;
  settings)
    [ "$*" = "ls --json" ] || unknown "settings $*"
    cat "$STATE/settings" ;;
  ls)
    [ "$*" = "--json" ] || unknown "$*"
    list=""
    for place in "$STATE"/*/; do
      [ -d "$place" ] || continue
      list="$list${list:+, }$(printf '{"name": "%s", "agent": "shell", "status": "%s", "workspaces": ["%s"]}' \
        "$(basename "$place")" "$(cat "$place/status")" "$(cat "$place/folder")")"
    done
    echo "[$list]" ;;
  stop)
    [ $# -eq 1 ] && [[ "$1" != -* ]] || unknown "stop $*"
    need "$1"; echo stopped > "$STATE/$1/status" ;;
  rm)
    [ $# -eq 2 ] && [ "$1" = --force ] || unknown "rm $*"
    need "$2"; [ "$BREAK" != rm ] || fail 1 "the sandbox is busy"
    rm -r "${STATE:?}/$2" ;;
  *) unknown "$command" ;;
esac

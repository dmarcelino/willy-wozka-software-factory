#!/bin/bash
# Stands in for curl in the stand-in for sbx. Connects to nothing but a server on this machine, and only
# when LEAKS is `host`. Otherwise it does what the proxy of sbx does: refuse, and log the host.
set -u
direct="$(printf '%s\n' "$@" | sed -n '/^--noproxy$/{n;p;}')"; url="${!#}"
host="${url#*://}"; host="${host%/}"
case "$url" in https:*) host="$host:443" ;; http://*:[0-9]*) ;; *) host="$host:80" ;; esac
host="${host/host.docker.internal/localhost}"
[ "$BREAK" != curl ] || exit 127
case "$LEAKS:$host" in
  network:example.com:443 | address:1.1.1.1:80 | connectors:mcp-proxy.anthropic.com:443) echo "$host" >> "$LOG-allowed"; printf '200 ' ;;
  direct:example.com:443) echo "$host" >> "$LOG-blocked"; if [ "$direct" = "*" ]; then printf '200 '; else printf '403 '; fi ;;
  host:localhost:*) echo "$host" >> "$LOG-blocked"; /usr/bin/curl -s -o /dev/null "http://127.0.0.1:${host##*:}/"; printf '200 ' ;;
  *) echo "$host" >> "$LOG-blocked"; if [ "$direct" = "*" ]; then printf '000 '; else printf '403 '; fi ;;
esac

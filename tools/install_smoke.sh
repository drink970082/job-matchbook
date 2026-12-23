#!/usr/bin/env bash
# Checks a stack that is already up, from the outside, as a new user or an AI client reaches it.
#   tools/install_smoke.sh demo      after `make demo`
#   tools/install_smoke.sh install   after `make up` on a new checkout (no key, no board yet)
# It starts, stops and changes nothing. CI's Install job runs both.
set -euo pipefail

die() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

# $1 is the expected status, $2 the URL; the rest goes to curl.
expect_status() {
    local want=$1 url=$2 got
    shift 2
    got=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$@" "$url") || true
    [ "$got" = "$want" ] || die "$url answered $got, expected $want"
    ok "$url answers $want"
}

# One JSON-RPC call to MCP; $1 is the body.
mcp() {
    curl -sS --fail --max-time 20 "$MCP" -H "Authorization: Bearer $KEY" \
        -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d "$1"
}

# $1 names the check, $2 is the reply, $3 the text it must hold.
holds() {
    case "$2" in *"$3"*) ok "$1" ;; *) die "$1: no '$3' in the reply: ${2:0:400}" ;; esac
}

case "${1:-}" in
demo)
    WEB="http://127.0.0.1:${DEMO_WEB_PORT:-3200}"
    MCP="http://127.0.0.1:${DEMO_MCP_PORT:-3201}/mcp"
    KEY=matchbook-demo
    expect_status 200 "$WEB/api/health"
    for page in jobs applications sources activity settings; do expect_status 200 "$WEB/$page"; done
    expect_status 401 "$MCP" -X POST -H 'Authorization: Bearer wrong'
    holds "MCP initialize" "$(mcp '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}')" '"serverInfo"'
    holds "MCP tools/list" "$(mcp '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}')" '"list_jobs"'
    holds "MCP list_jobs, kept" "$(mcp '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_jobs","arguments":{}}}')" 'Software Engineer, Fleet Scheduling'
    holds "MCP list_jobs, cut, with the reason" "$(mcp '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"list_jobs","arguments":{"state":"cut"}}}')" 'no visa sponsorship offered'
    ;;
install)
    port() { sed -n "s/^$1=//p" .env | tail -1; }
    [ -f .env ] || die "no .env in this directory"
    WEB="http://127.0.0.1:$(p=$(port WEB_PUBLISH_PORT); echo "${p:-3000}")"
    MCP="http://127.0.0.1:$(p=$(port MCP_PUBLISH_PORT); echo "${p:-3001}")/mcp"
    grep -qx 'COMPOSE_PROFILES=worker' .env || die ".env does not turn the worker on"
    expect_status 200 "$WEB/api/health"
    expect_status 200 "$WEB/settings"
    expect_status 503 "$MCP" -X POST   # off until a key exists
    [ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' ats-worker)" = "true 0" ] || die "ats-worker is not running, or restarts"
    ok "ats-worker runs"
    [ -O db/applications.db ] || die "db/applications.db does not belong to this user"
    ok "the database belongs to this user"
    ;;
*)
    die "usage: tools/install_smoke.sh demo|install"
    ;;
esac
echo "smoke passed: $1"

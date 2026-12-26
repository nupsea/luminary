# shellcheck shell=bash
# Questions to Tailscale on this computer, for scripts that serve Luminary to a phone
# (luminary.sh with TAILSCALE=1, phone_test_server.sh). Sourced, not run. Each function
# prints its answer, or prints why there is none to stderr and returns 1; none exits.

# The Tailscale CLI: on PATH, or inside the macOS app.
ts_cli() {
    if command -v tailscale >/dev/null; then
        echo tailscale
    elif [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then
        echo /Applications/Tailscale.app/Contents/MacOS/Tailscale
    else
        echo "Tailscale is not installed: https://tailscale.com/download" >&2
        return 1
    fi
}

# This computer's ts.net name, once Tailscale is connected with MagicDNS and HTTPS certificates.
ts_name() {
    "$1" status --json | python3 -c '
import json, sys
try:
    s = json.load(sys.stdin)
except ValueError:
    sys.exit("Tailscale did not answer; is it running?")
if s.get("BackendState") != "Running":
    sys.exit("Tailscale is not connected; sign in and turn it on.")
name = (s.get("Self") or {}).get("DNSName", "").rstrip(".")
if not name.endswith(".ts.net"):
    sys.exit("No ts.net name: turn on MagicDNS at https://login.tailscale.com/admin/dns")
if not s.get("CertDomains"):
    sys.exit("No HTTPS certificate: turn on HTTPS Certificates at https://login.tailscale.com/admin/dns")
print(name)'
}

# What `tailscale serve` does with one https port: the proxy target of its web handler, "tcp"
# for a raw TCP forward, or nothing when the port is free. Two apps share the ts.net name by
# taking a port each, so only this port is looked at.
ts_https_target() {
    "$1" serve status --json 2>/dev/null | python3 -c '
import json, sys
port = sys.argv[1]
try:
    config = json.load(sys.stdin)
except ValueError:
    config = {}
for listener, entry in (config.get("Web") or {}).items():
    if listener.rpartition(":")[2] == port:
        for handler in ((entry or {}).get("Handlers") or {}).values():
            print((handler or {}).get("Proxy") or "web")
            sys.exit()
tcp = (config.get("TCP") or {}).get(port)
if tcp and not tcp.get("HTTPS"):
    print("tcp")' "$2"
}

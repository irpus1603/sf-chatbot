#!/usr/bin/env bash
# Make a self-signed TLS certificate for serving the app on this machine's LAN address.
# Usage: scripts/make-lan-cert.sh [extra-ip-or-hostname ...]
# Covers localhost, 127.0.0.1 and every IPv4 address of this machine, plus any arguments.
# Output: .data/certs/lan.key (mode 600) and .data/certs/lan.crt. .data/ is git-ignored.
set -euo pipefail

cd "$(dirname "$0")/.."
out=.data/certs
mkdir -p "$out"
chmod 700 .data "$out" 2>/dev/null || true

ips=$( (ifconfig 2>/dev/null || ip -4 addr 2>/dev/null) | awk '/inet /{sub("addr:","",$2); split($2,a,"/"); print a[1]}' | grep -v '^127\.' | sort -u)

san="DNS:localhost,IP:127.0.0.1"
for ip in $ips; do san="$san,IP:$ip"; done
for extra in "$@"; do
  if [[ $extra =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then san="$san,IP:$extra"; else san="$san,DNS:$extra"; fi
done

openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 825 \
  -keyout "$out/lan.key" -out "$out/lan.crt" \
  -subj "/CN=CPQ Insight (local)" \
  -addext "subjectAltName=$san" \
  -addext "basicConstraints=critical,CA:FALSE" \
  -addext "extendedKeyUsage=serverAuth" 2>/dev/null
chmod 600 "$out/lan.key"

echo "Certificate: $out/lan.crt"
echo "Covers: $san"

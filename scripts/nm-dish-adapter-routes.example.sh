#!/usr/bin/env bash
# Example: keep an extra USB dish adapter off the default route (NetworkManager).
# The installer never runs this. Read it, then run the nmcli commands yourself as root.
#
# Placeholders:
#   CONN="Dish USB"          NetworkManager connection name (nmcli -t -f NAME,DEVICE con show)
#   GW=192.168.1.1           that adapter's gateway on the dish LAN
#
# Save current values first, apply, then restore if you need to undo.
set -euo pipefail

CONN=${CONN:-Dish USB}
GW=${GW:-192.168.1.1}
SAVE=${SAVE:-/tmp/nm-dish-adapter-routes.prev}

echo "Saving current IPv4 settings for connection: $CONN"
nmcli -g ipv4.never-default,ipv4.route-metric,ipv4.ignore-auto-dns,ipv4.routes \
  connection show "$CONN" | tee "$SAVE"

echo "Applying never-default, metric 900, dish host route, ignore-auto-dns"
nmcli connection modify "$CONN" \
  ipv4.never-default yes \
  ipv4.route-metric 900 \
  ipv4.ignore-auto-dns yes \
  +ipv4.routes "192.168.100.1/32 ${GW} 900"
nmcli connection up "$CONN"

cat <<EOF
Saved prior values in $SAVE
To restore (example; paste the saved never-default / metric / ignore-auto-dns / routes):
  nmcli connection modify "$CONN" ipv4.never-default no ipv4.route-metric -1 ipv4.ignore-auto-dns no ipv4.routes ""
  nmcli connection up "$CONN"
EOF

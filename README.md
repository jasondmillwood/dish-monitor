# Dish Monitor

[![CI](https://github.com/jasondmillwood/dish-monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/jasondmillwood/dish-monitor/actions/workflows/ci.yml)


![Dish Monitor with two simulated dishes](docs/screenshot.png)

A small self-hosted dashboard for **one or more Starlink-compatible dishes**. It shows live state, down/up throughput, ping, drop rate, obstruction, uptime and a short sparkline for each dish, refreshed every few seconds.

> Unofficial. Not affiliated with, endorsed by or sponsored by SpaceX or Starlink. "Starlink" is used only to say which hardware this works with. It reads the dish's local, undocumented status API, which can change with any firmware update.

- One dish: works on any machine that can reach the dish (Wi-Fi or Ethernet).
- Two or more dishes: every dish answers on the same address (`192.168.100.1`), so the machine needs **one network adapter per dish**. Dish Monitor binds each dish's traffic to its own adapter, and the cards stay LIVE. Up to 8 dishes.
- With two or more dishes but one adapter, the dish you're connected to is LIVE and the others show last-known values (STALE).
- Read-only: it never changes dish settings.

## Install (Linux, one command)

Needs Node.js 20 or newer and a systemd user session. No root.

```bash
# one dish
curl -fsSL https://raw.githubusercontent.com/jasondmillwood/dish-monitor/v0.2.0/install.sh | bash -s -- --dishes 1

# two dishes, one Wi-Fi adapter each (find names with: ip -br link)
curl -fsSL https://raw.githubusercontent.com/jasondmillwood/dish-monitor/v0.2.0/install.sh | bash -s -- --dishes 2 --iface1 wlan0 --iface2 wlan1

# three dishes; a USB adapter can be selected as usb:VID:PID
# Replace VID:PID with the adapter's hex vendor and product IDs from `lsusb` (for example usb:abcd:1234).
curl -fsSL https://raw.githubusercontent.com/jasondmillwood/dish-monitor/v0.2.0/install.sh | bash -s -- --dishes 3 --iface1 wlan0 --iface2 usb:VID:PID --iface3 wlan2
```

Then open `http://localhost:8787`.

Prefer not to pipe to bash? Download `install.sh`, read it, then run it with the same options. From a local checkout: `git clone https://github.com/jasondmillwood/dish-monitor && cd dish-monitor && ./install.sh --source . --dishes 1`.

| Option | Meaning |
|---|---|
| `--dishes 1..8` | number of dishes (default 1) |
| `--iface1` … `--ifaceN`, or repeated `--iface` | network adapter for each dish (needed for every dish to stay LIVE). `--iface1` and `--iface2` still work. An adapter may be a name (`wlan0`) or `usb:VID:PID`. Replace `VID:PID` with the adapter's hex vendor and product IDs from `lsusb`; the resolver requires hex IDs. |
| `--port N`, `--host ADDR` | listen port (8787) and address (`0.0.0.0` = your LAN; `127.0.0.1` = this machine only) |
| `--watchdog` | also install a timer that rejoins a dish Wi-Fi after a dish reboot (NetworkManager) |
| `--mock` | demo mode with simulated dishes |
| `--dry-run` | print every step and file, change nothing |
| `--uninstall [--purge]` | remove the service and code; `--purge` also deletes config and data |

Locations: code `~/.local/share/dish-monitor`, config `~/.config/dish-monitor/config.json` (mode 600, never overwritten on upgrade), data `~/.local/state/dish-monitor`, service `dish-monitor.service` (`systemctl --user status dish-monitor`).
To keep it running after you log out: `loginctl enable-linger $USER`.

The systemd unit is `Type=simple`, so `systemctl --user restart dish-monitor` returns before the HTTP port is listening. Callers and scripts should wait for `/api/health` with retries (for example up to 20 s, every 0.5 s) before checking status.

## Configuration

Every setting is in one file, `config.json`. Examples: `config.example.json` (one dish), `config.two-dish.example.json` (two dishes) and `config.multi-dish.example.json` (three dishes). In the multi-dish example, `usb:VID:PID` is a placeholder: replace `VID:PID` with the USB adapter's hex vendor and product IDs from `lsusb`. The resolver requires those hex IDs.

| Field | Meaning |
|---|---|
| `title`, `subtitle` | header text |
| `pollIntervalMs` | how often dishes are polled (default 3000) |
| `mode` | `auto` (dual when 2 or more dishes have an adapter), `dual` or `single` |
| `dishes[]` | 1 to 8 entries, shown in this order |
| `dishes[].slot` | short id, `a-z 0-9 _ -` (used in URLs and data file names) |
| `dishes[].label` | name on the card |
| `dishes[].kind` | optional `standard` or `mini`; helps one-adapter mode tell dishes apart |
| `dishes[].deviceId` | optional: pin a slot to a dish id (shown on the card once seen) |
| `dishes[].address` | dish address, normally `192.168.100.1:9200` |
| `dishes[].interface` | adapter name, e.g. `wlan0`, or `usb:VID:PID` (two-or-more-dish setups). Replace `VID:PID` with hex vendor and product IDs from `lsusb`. The USB selector is resolved at connect time; `/api/config`, `/api/status` and logs keep showing the configured selector. |
| `dishes[].localAddress` | Windows/macOS only: that adapter's IPv4, used when no interface is set |
| `dishes[].ssidHint`, `wifiHint` | optional text shown on the card |

Environment overrides: `CONFIG_PATH`, `DATA_DIR`, `PORT`, `HOST`, `POLL_MS`, `MODE`, `MOCK=1`, `DISHn_IFACE`, `DISHn_ADDR`, `DISHn_LOCAL_ADDR`, `PROXY_BASE_PORT` (default 19001).

### Wi-Fi watchdog (optional)
`~/.config/dish-monitor/watchdog.conf` has one line per dish: the NetworkManager connection name, a TAB, then the adapter. For example: `Roof dish wifi<TAB>wlan0`. List connection names with `nmcli -t -f NAME,DEVICE con show`.

## How two or more dishes on one machine work
Each dish gets a local proxy (`127.0.0.1:19001`, `:19002`, …). The proxy opens its upstream connection bound to that dish's adapter with `SO_BINDTODEVICE`. Linux 5.7+ allows this without root.
If the bind is refused, the proxy uses the adapter's *current* IPv4 as the source address. That address is looked up on every connect, so DHCP changes don't break it.
`interface` may be a plain name or `usb:VID:PID`. `VID` and `PID` must be the adapter's hex vendor and product IDs (from `lsusb`, matching sysfs `idVendor` / `idProduct`); the resolver requires hex IDs and treats a non-hex placeholder as unavailable. The USB form is resolved at connect time from `/sys/class/net/*/device` (walking up to 4 parent directories for `idVendor` / `idProduct`) and is used only when exactly one interface matches. Status, config and logs keep the configured selector.
Check `/api/config` to see which method each dish uses.

**Policy routing (optional, root):** `scripts/linux-dual-nic-routes.sh` is an alternative based on routes. Read it first, then run it yourself with `sudo -E` and `DISH1_IFACE/DISH1_GW/DISH1_LOCAL` and `DISH2_…` set. The installer never runs it.

**NetworkManager: keep an extra USB dish adapter off the default route (optional, root).** A USB dish adapter that becomes the default route can steal the machine's internet path. Save the current values, then set `ipv4.never-default yes`, `ipv4.route-metric 900`, a `192.168.100.1/32` host route via that adapter's gateway with metric 900, and `ipv4.ignore-auto-dns yes`. Use your own connection name (placeholder `Dish USB` below). `scripts/nm-dish-adapter-routes.example.sh` shows the same steps; the installer never runs it.

```bash
# save
nmcli -g ipv4.never-default,ipv4.route-metric,ipv4.ignore-auto-dns,ipv4.routes \
  connection show "Dish USB"

# apply (root)
sudo nmcli connection modify "Dish USB" \
  ipv4.never-default yes \
  ipv4.route-metric 900 \
  ipv4.ignore-auto-dns yes \
  +ipv4.routes "192.168.100.1/32 192.168.1.1 900"
sudo nmcli connection up "Dish USB"

# restore the values you saved (example)
sudo nmcli connection modify "Dish USB" \
  ipv4.never-default no \
  ipv4.route-metric -1 \
  ipv4.ignore-auto-dns no \
  ipv4.routes ""
sudo nmcli connection up "Dish USB"
```

## API
`GET /api/status` (all dishes), `/api/config`, `/api/dishes/<slot>`, `/api/dish/<slot>/history` (the dish's raw recent history, for loggers), `/api/health`.
The API has no login, so keep it on your LAN or a private VPN. Don't expose it to the internet.
There are no CORS headers, so web pages on other sites can't read it; the built-in UI and server-side clients are unaffected.

`/api/dish/<slot>/history` asks the dish at most once per `HISTORY_MIN_INTERVAL_MS` (default 10 s) per dish; other callers get the cached copy (`cached: true`, `fetchedAt` = when the dish answered). Each client may call it `HISTORY_RATE_MAX` (30) times per `HISTORY_RATE_WINDOW_MS` (60 s) per dish, then gets `429` with `Retry-After` (loopback and `HISTORY_RATE_EXEMPT=ip,ip` are never limited). A dish that can't be reached gives `503 {"away": true}`.
The poller refreshes the sparkline from history every `HISTORY_POLL_MS` (30 s) and keeps each status call inside the poll interval. A dish that says it's connected but reports 0 for everything is flagged `schemaSuspect` (firmware may have moved the fields) and logged once.
Logging: `LOG_LEVEL=debug` shows per-poll lines; the default prints a summary every 10 minutes. `FASTIFY_LOG=info` turns request logs on.

## Development
```bash
npm ci
MOCK=1 npm run dev      # API :8787 + UI :5173
npm run build && npm start   # production: node dist/server/index.js
npm test                # unit, server (1, 2 and 3 dishes), client and installer tests
python3 scripts/public-scrub.py --history .   # no private IPs / tokens in tree or history
npm run typecheck
```

In demo mode (`MOCK=1` or `MOCK=true`), `/api/dish/<slot>/history` answers `503 {"away": true}` unless you also set `MOCK_HISTORY=1`, which serves a small mock history (it has no effect without `MOCK`).

The **Speed test** button on a card runs in your browser against Cloudflare's public speed endpoint. It measures your current internet path, not the dish API, and runs only when you press it.

## Built to be extended

Dish Monitor is meant as a base: a small server that polls one or more dishes, and a UI on top of it. Build on either half.

**Use the API.** This is the easiest way, and it is how homehub's `starlink` module works. Read:
- `GET /api/status` for all dishes
- `/api/dishes/<slot>` for one dish
- `/api/dish/<slot>/history` for the dish's raw recent history

Callers on loopback, and any IPs listed in `HISTORY_RATE_EXEMPT`, are never rate limited.

**Change the server.** It is one Fastify app in `server/index.ts`. Endpoints are plain `app.get(...)` calls. The latest reading per dish is in the `DishStore` (`store.dishes[slot]`, `store.snapshot()`), which the poller in `server/poller.ts` keeps filled. Config is `config.json`, read by `server/config.ts`. A new key needs a field in `AppConfig` there.

```ts
// server/index.ts, next to the other routes
app.get('/api/online', async () =>
  Object.keys(store.dishes).filter((s) => store.dishes[s].state === 'CONNECTED'));
```

**Change the UI.** It is React + Vite in `client/src/` (`App.tsx`, `styles.css`), and it reads `/api/config` and `/api/status`. To work without a dish, run `MOCK=1 npm run dev`. Then run `npm test` before you share.

There is no plugin system. Extending means editing these files, and that is fine.

**Forks, spoons and knives welcome.** Fork it, spoon it (take a piece), knife it (cut it down to one card): all of it is welcome. You don't need to ask. There are no conditions beyond the MIT license.

## License
MIT; see `LICENSE`. Third-party packages and their licenses are listed in `THIRD_PARTY_LICENSES` (all runtime packages are permissive).
Contributing: `CONTRIBUTING.md`. Security reports: `SECURITY.md`.

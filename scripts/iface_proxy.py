#!/usr/bin/env python3
"""TCP proxy that binds outbound traffic to a specific NIC.

Usage:
  iface_proxy.py --listen 127.0.0.1:19001 --target 192.168.100.1:9200 \
    [--interface wlan0|usb:VID:PID] [--local-address 192.168.1.10]

Linux: binds by interface NAME with SO_BINDTODEVICE (allowed for unprivileged
users on Linux >= 5.7, so no root/CAP_NET_RAW is needed). The interface's IP is
never pinned: both Wi-Fi links use DHCP, and a pinned source IP that the NIC no
longer holds fails every connect with EADDRNOTAVAIL ("Cannot assign requested
address") - that killed the Home feed for ~20 h on 2026-10-17.
If SO_BINDTODEVICE is refused, the interface's CURRENT IPv4 is looked up at
connect time (SIOCGIFADDR) and used as the source address instead.
--interface also accepts usb:<vid>:<pid>. That selector is resolved at connect
time by walking /sys/class/net/*/device (and up to 4 parent directories) for
idVendor/idProduct. The match is used only when exactly one interface matches.
Logs and errors always print the configured selector, never a resolved name.
--local-address is only used when no --interface is given (Windows/macOS).
Connect errors are logged at most once per minute per error, with a count.
"""
from __future__ import annotations

import argparse
import fcntl
import os
import re
import select
import socket
import struct
import sys
import threading
import time

SIOCGIFADDR = 0x8915
USB_SELECTOR_RE = re.compile(r"^usb:([0-9A-Fa-f]{1,4}):([0-9A-Fa-f]{1,4})$")
USB_PREFIX_RE = re.compile(r"^usb:", re.I)
_log_lock = threading.Lock()
_log_state: dict[str, list] = {}   # key -> [last_print_ts, suppressed_count]


def log_limited(key: str, msg: str, every: float = 60.0) -> None:
    now = time.time()
    with _log_lock:
        st = _log_state.setdefault(key, [0.0, 0])
        if now - st[0] >= every:
            extra = f" (+{st[1]} similar in last {int(now - st[0])} s)" if st[1] and st[0] else ""
            print(msg + extra, file=sys.stderr, flush=True)
            st[0], st[1] = now, 0
        else:
            st[1] += 1


def parse_hostport(s: str) -> tuple[str, int]:
    host, _, port = s.rpartition(":")
    if not host or not port:
        raise ValueError(f"expected host:port, got {s!r}")
    return host, int(port)


def sysfs_net_root() -> str:
    return os.environ.get("IFACE_PROXY_SYSFS", "/sys/class/net")


def _read_sysfs_id(path: str) -> str | None:
    try:
        with open(path, encoding="ascii") as f:
            value = f.read().strip().lower()
    except OSError:
        return None
    return value or None


def _norm_usb_id(value: str) -> str:
    return value.strip().lower().zfill(4)


def usb_ids_for_iface(iface: str, net_root: str | None = None) -> tuple[str, str] | None:
    """Return (vid, pid) for a net iface, walking up to 4 parent dirs from .../device."""
    root = net_root if net_root is not None else sysfs_net_root()
    device = os.path.join(root, iface, "device")
    if not os.path.exists(device):
        return None
    current = os.path.realpath(device)
    for _ in range(5):  # device dir + up to 4 parents
        vid = _read_sysfs_id(os.path.join(current, "idVendor"))
        pid = _read_sysfs_id(os.path.join(current, "idProduct"))
        if vid and pid:
            return _norm_usb_id(vid), _norm_usb_id(pid)
        parent = os.path.dirname(current)
        if parent == current:
            break
        current = parent
    return None


def matching_usb_ifaces(vid: str, pid: str, net_root: str | None = None) -> list[str]:
    root = net_root if net_root is not None else sysfs_net_root()
    want_vid, want_pid = _norm_usb_id(vid), _norm_usb_id(pid)
    matches: list[str] = []
    try:
        names = os.listdir(root)
    except OSError:
        return []
    for name in names:
        ids = usb_ids_for_iface(name, root)
        if ids and ids[0] == want_vid and ids[1] == want_pid:
            matches.append(name)
    matches.sort()
    return matches


def resolve_interface(selector: str | None, net_root: str | None = None) -> str | None:
    """Map a configured selector to an OS interface name.

    Plain names are returned unchanged. usb:VID:PID is resolved at call time and
    succeeds only when exactly one interface matches. Raises OSError otherwise.
    Callers that log or report status must keep using `selector`, not the result.
    """
    if not selector:
        return None
    m = USB_SELECTOR_RE.match(selector)
    if not m:
        if USB_PREFIX_RE.match(selector):
            raise OSError(f"adapter {selector} unavailable")
        return selector
    matches = matching_usb_ifaces(m.group(1), m.group(2), net_root)
    if len(matches) != 1:
        raise OSError(f"adapter {selector} unavailable")
    return matches[0]


def iface_ipv4(iface: str) -> str | None:
    """Current IPv4 of iface, or None if it has none (down / no DHCP lease)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        res = fcntl.ioctl(s.fileno(), SIOCGIFADDR, struct.pack("256s", iface.encode()[:15]))
        return socket.inet_ntoa(res[20:24])
    except OSError:
        return None
    finally:
        s.close()


def selector_ipv4(selector: str | None) -> str | None:
    if not selector:
        return None
    try:
        resolved = resolve_interface(selector)
    except OSError:
        return None
    return iface_ipv4(resolved) if resolved else None


_bindtodevice_ok: bool | None = None


def bind_outbound(iface: str | None, local_addr: str | None) -> socket.socket:
    global _bindtodevice_ok
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    if iface:
        try:
            resolved = resolve_interface(iface)
        except OSError:
            sock.close()
            raise
        if not resolved:
            sock.close()
            raise OSError(f"adapter {iface} unavailable")
        if _bindtodevice_ok is not False:
            try:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, resolved.encode() + b"\0")
                _bindtodevice_ok = True
                return sock
            except (AttributeError, OSError) as e:
                _bindtodevice_ok = False
                print(f"[iface_proxy] SO_BINDTODEVICE({iface}) unavailable: {e}; "
                      f"falling back to the interface's current IP", file=sys.stderr, flush=True)
        ip = iface_ipv4(resolved)
        if not ip:
            sock.close()
            raise OSError(f"interface {iface} has no IPv4 address right now (down or no DHCP lease)")
        sock.bind((ip, 0))
        return sock
    if local_addr:
        sock.bind((local_addr, 0))
    return sock


def pipe(a: socket.socket, b: socket.socket) -> None:
    try:
        while True:
            r, _, _ = select.select([a, b], [], [], 60)
            if not r:
                continue
            for src, dst in ((a, b), (b, a)):
                if src in r:
                    data = src.recv(65536)
                    if not data:
                        return
                    dst.sendall(data)
    except OSError:
        pass
    finally:
        for s in (a, b):
            try:
                s.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                s.close()
            except OSError:
                pass


def handle(client: socket.socket, target: tuple[str, int], iface: str | None, local_addr: str | None) -> None:
    upstream = None
    try:
        upstream = bind_outbound(iface, local_addr)
        upstream.settimeout(5)
        upstream.connect(target)
        upstream.settimeout(None)
    except OSError as e:
        log_limited(f"connect:{type(e).__name__}:{getattr(e, 'errno', '')}",
                    f"[iface_proxy] connect {target} via iface={iface or '-'} failed: {e}")
        if upstream is not None:
            upstream.close()
        client.close()
        return
    pipe(client, upstream)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--listen", default="")
    ap.add_argument("--target", default="")
    ap.add_argument("--interface", default="")
    ap.add_argument("--local-address", default="")
    ap.add_argument("--resolve-only", action="store_true",
                    help=argparse.SUPPRESS)
    args = ap.parse_args()

    iface = args.interface or None
    if args.resolve_only:
        try:
            resolved = resolve_interface(iface)
        except OSError as e:
            print(str(e), file=sys.stderr)
            return 1
        print("ok" if resolved else "")
        return 0

    if not args.listen or not args.target:
        ap.error("--listen and --target are required")

    listen = parse_hostport(args.listen)
    target = parse_hostport(args.target)
    local_addr = None if iface else (args.local_address or None)
    if iface and args.local_address:
        print(f"[iface_proxy] ignoring --local-address {args.local_address}: binding by interface {iface} instead",
              flush=True)

    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(listen)
    server.listen(32)
    print(
        f"[iface_proxy] {args.listen} -> {args.target} iface={iface or '-'} local={local_addr or '-'} "
        f"(current {iface or '-'} IPv4: {selector_ipv4(iface) or '-'})",
        flush=True,
    )

    while True:
        client, _ = server.accept()
        threading.Thread(
            target=handle, args=(client, target, iface, local_addr), daemon=True
        ).start()


if __name__ == "__main__":
    raise SystemExit(main())

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { freePort, ROOT, sleep } from './helpers/server.js';

const PY = path.join(ROOT, 'scripts/iface_proxy.py');
const SELECTOR = 'usb:abcd:1234';

function writeId(dir: string, vid: string, pid: string) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'idVendor'), `${vid}\n`);
  fs.writeFileSync(path.join(dir, 'idProduct'), `${pid}\n`);
}

/** Fake /sys/class/net with USB ids N parents above each iface's device dir. */
function fakeSysfs(entries: { iface: string; vid: string; pid: string; parents?: number }[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-sysfs-'));
  const net = path.join(root, 'class', 'net');
  fs.mkdirSync(net, { recursive: true });
  for (const e of entries) {
    const parents = e.parents ?? 1;
    const idDir = path.join(root, 'devices', e.iface);
    let deviceDir = idDir;
    for (let i = 0; i < parents; i++) deviceDir = path.join(deviceDir, `l${i}`);
    fs.mkdirSync(deviceDir, { recursive: true });
    writeId(idDir, e.vid, e.pid);
    const ifaceDir = path.join(net, e.iface);
    fs.mkdirSync(ifaceDir, { recursive: true });
    fs.symlinkSync(deviceDir, path.join(ifaceDir, 'device'));
  }
  return net;
}

function resolve(sysfs: string, selector: string) {
  return spawnSync('python3', [PY, '--resolve-only', '--interface', selector], {
    encoding: 'utf8',
    env: { ...process.env, IFACE_PROXY_SYSFS: sysfs },
  });
}

test('usb:VID:PID resolves only when exactly one interface matches', () => {
  const one = fakeSysfs([{ iface: 'ethusb0', vid: 'abcd', pid: '1234', parents: 1 }]);
  const ok = resolve(one, SELECTOR);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), 'ok');
  assert.doesNotMatch(ok.stdout + ok.stderr, /ethusb0/);
  assert.doesNotMatch(ok.stdout + ok.stderr, /wlx[0-9a-f]+/i);

  const none = fakeSysfs([{ iface: 'ethusb0', vid: 'abcd', pid: '9999' }]);
  const zero = resolve(none, SELECTOR);
  assert.notEqual(zero.status, 0);
  assert.match(zero.stderr, /usb:abcd:1234/);
  assert.doesNotMatch(zero.stdout + zero.stderr, /ethusb0/);

  const two = fakeSysfs([
    { iface: 'ethusb0', vid: 'abcd', pid: '1234' },
    { iface: 'ethusb1', vid: 'ABCD', pid: '1234' },
  ]);
  const amb = resolve(two, SELECTOR);
  assert.notEqual(amb.status, 0);
  assert.match(amb.stderr, /unavailable/);
  assert.doesNotMatch(amb.stdout + amb.stderr, /ethusb0|ethusb1/);
});

test('usb:VID:PID walks up to 4 parent directories, not 5', () => {
  const four = fakeSysfs([{ iface: 'ethusb0', vid: 'abcd', pid: '1234', parents: 4 }]);
  assert.equal(resolve(four, SELECTOR).status, 0);
  const five = fakeSysfs([{ iface: 'ethusb0', vid: 'abcd', pid: '1234', parents: 5 }]);
  assert.notEqual(resolve(five, SELECTOR).status, 0);
});

test('plain interface names still resolve as themselves', () => {
  const r = resolve('/nonexistent-sysfs', 'wlan0');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'ok');
});

test('iface_proxy logs the usb selector and never a resolved or wlx name', async () => {
  const sysfs = fakeSysfs([{ iface: 'ethusb0', vid: 'abcd', pid: '1234' }]);
  const port = await freePort();
  const dead = await freePort();
  const p = spawn('python3', [PY, '--listen', `127.0.0.1:${port}`, '--target', `127.0.0.1:${dead}`, '--interface', SELECTOR], {
    env: { ...process.env, IFACE_PROXY_SYSFS: sysfs },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  p.stdout.on('data', (b) => { out += b; });
  p.stderr.on('data', (b) => { out += b; });
  try {
    await sleep(400);
    await new Promise<void>((res) => { const c = net.connect(port, '127.0.0.1'); c.on('close', () => res()); c.on('error', () => {}); });
    await sleep(200);
    assert.match(out, /usb:abcd:1234/);
    assert.doesNotMatch(out, /ethusb0/);
    assert.doesNotMatch(out, /wlx[0-9a-f]+/i);
    assert.equal(p.exitCode, null, 'proxy stays up when the adapter cannot connect');
  } finally {
    p.kill('SIGTERM');
  }
});

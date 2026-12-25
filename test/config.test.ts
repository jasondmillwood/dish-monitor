import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeConfig, resolveMode, ConfigError } from '../server/config.js';

const one = JSON.parse(fs.readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'));
const two = JSON.parse(fs.readFileSync(new URL('../config.two-dish.example.json', import.meta.url), 'utf8'));
const multi = JSON.parse(fs.readFileSync(new URL('../config.multi-dish.example.json', import.meta.url), 'utf8'));

test('empty config -> one default dish, single mode', () => {
  const c = normalizeConfig({}, {});
  assert.equal(c.dishes.length, 1);
  assert.equal(c.dishes[0].slot, 'dish1');
  assert.equal(c.title, 'Dish Monitor');
  assert.equal(resolveMode(c), 'single');
});

test('1-dish example: single mode even if mode=dual', () => {
  const c = normalizeConfig({ ...one, mode: 'dual' }, {});
  assert.equal(c.dishes.length, 1);
  assert.equal(resolveMode(c), 'single');
});

test('2-dish example with interfaces -> dual', () => {
  const c = normalizeConfig(two, {});
  assert.deepEqual(c.dishes.map((d) => d.slot), ['roof', 'mini']);
  assert.equal(resolveMode(c), 'dual');
});

test('2 dishes without interfaces -> single-NIC fallback', () => {
  const c = normalizeConfig({ dishes: [{ slot: 'a' }, { slot: 'b' }] as any }, {});
  assert.equal(resolveMode(c), 'single');
});

test('env overrides per dish index', () => {
  const c = normalizeConfig({ dishes: [{ slot: 'a' }, { slot: 'b' }] as any }, { DISH1_IFACE: 'eth9', DISH2_IFACE: 'eth8' });
  assert.equal(c.dishes[1].interface, 'eth8');
  assert.equal(resolveMode(c), 'dual');
});

test('3-dish example: default subtitle, usb selector kept, dual when 2+ adapters', () => {
  const c = normalizeConfig(multi, {});
  assert.deepEqual(c.dishes.map((d) => d.slot), ['roof', 'mini', 'cabin']);
  assert.equal(c.subtitle, '3 dishes');
  assert.equal(c.dishes[1].interface, 'usb:VID:PID');
  assert.equal(resolveMode(c), 'dual');
});

test('N-dish: 8 accepted, subtitle "N dishes", env overrides for n>2, auto dual at 2 binds', () => {
  const dishes = Array.from({ length: 8 }, (_, i) => ({ slot: `d${i + 1}` }));
  const c = normalizeConfig({ dishes } as any, {
    DISH3_IFACE: 'usb:VID:PID',
    DISH3_ADDR: '192.168.100.1:9200',
    DISH3_LOCAL_ADDR: '192.168.1.10',
    DISH8_IFACE: 'wlan7',
  });
  assert.equal(c.dishes.length, 8);
  assert.equal(c.subtitle, '8 dishes');
  assert.equal(c.dishes[2].interface, 'usb:VID:PID');
  assert.equal(c.dishes[2].address, '192.168.100.1:9200');
  assert.equal(c.dishes[2].localAddress, '192.168.1.10');
  assert.equal(c.dishes[7].interface, 'wlan7');
  assert.equal(resolveMode(c), 'dual');
  const oneBind = normalizeConfig({ dishes: [{ slot: 'a', interface: 'wlan0' }, { slot: 'b' }, { slot: 'c' }] } as any, {});
  assert.equal(resolveMode(oneBind), 'single');
  const twoBind = normalizeConfig({ dishes: [{ slot: 'a', interface: 'wlan0' }, { slot: 'b' }, { slot: 'c', interface: 'usb:VID:PID' }] } as any, {});
  assert.equal(resolveMode(twoBind), 'dual');
});

test('rejects 9 dishes, duplicate or unsafe slots, bad mode', () => {
  assert.throws(() => normalizeConfig({ dishes: Array.from({ length: 9 }, () => ({})) as any }, {}), ConfigError);
  assert.throws(() => normalizeConfig({ dishes: [{ slot: 'x' }, { slot: 'x' }] as any }, {}), ConfigError);
  assert.throws(() => normalizeConfig({ dishes: [{ slot: '../etc' }] as any }, {}), ConfigError);
  assert.throws(() => normalizeConfig({ mode: 'both' as any }, {}), ConfigError);
});

// What Share has ticked (node:test; the button and its menu are in smoke.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PARTS, createTicks } from '../src/share.mjs';
import { LINK_PARTS } from '../src/link.mjs';

const KEY = 'linemap:share';
const memory = (kept) => { const m = new Map(kept === undefined ? [] : [[KEY, kept]]); return { get: (k) => m.get(k) ?? null, set: (k, v) => m.set(k, v) }; };
const ticked = (ticks) => Object.keys(PARTS).filter(ticks.has);

test('the menu has every part of a link', () => {
  assert.deepEqual(Object.keys(PARTS).sort(), [...LINK_PARTS].sort());
});

test('by default: what is picked and hidden, not how the map looks', () => {
  const ticks = createTicks(memory());
  assert.deepEqual(ticked(ticks), ['scenario', 'lines', 'nodes', 'hide']);
  assert.deepEqual(ticks.leftOut().sort(), ['labels', 'notes', 'routing', 'theme', 'through', 'view']);
  assert.ok(ticks.isDefault());
});

test('only what differs from the default is kept, for the next visit too; a reset forgets it', () => {
  const store = memory(), ticks = createTicks(store);
  ticks.set('theme', true);
  ticks.set('lines', false);
  assert.deepEqual(store.get(KEY), { theme: true, lines: false });
  assert.deepEqual(ticked(createTicks(store)), ['scenario', 'nodes', 'hide', 'theme']);
  ticks.set('theme', false);
  assert.deepEqual(store.get(KEY), { lines: false });
  assert.ok(!ticks.isDefault());
  ticks.reset();
  assert.deepEqual(store.get(KEY), {});
  assert.ok(ticks.isDefault() && ticks.has('lines'));
});

test('what is kept wrongly is ignored', () => {
  for (const kept of ['x', 3, ['lines'], { nope: true, toString: true, theme: 'yes', lines: true }]) {
    const ticks = createTicks(memory(kept));
    assert.ok(ticks.isDefault(), JSON.stringify(kept));
  }
});

// The URL hash: a link in and out, and the address (node:test; the page itself is in smoke.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readHash, hashOf, addressOf, plainLink, plainSettings, trimLink, LINK_PARTS } from '../src/link.mjs';
import { fillIn } from '../src/state.mjs';

const settings = (patch = {}) => ({ ...plainSettings(), ...patch });

test('src is read from the hash, decoded', () => {
  assert.equal(readHash('#src=examples/postal.dot').src, 'examples/postal.dot');
  assert.equal(readHash('#src=sub%20dir/a%26b.dot&hide=A').src, 'sub dir/a&b.dot');
  assert.equal(readHash('#hide=A').src, null);
  assert.equal(readHash('#src=').src, null);
});

test('src goes first, readable, and round-trips', () => {
  const src = 'https://example.com/sub dir/a&b.dot?x=1#y';
  const h = hashOf({ src, settings: settings({ hidden: new Set(['A']) }) });
  assert.match(h, /^#src=https:\/\/example\.com\/sub%20dir\/a%26b\.dot%3Fx%3D1%23y&hide=A$/);
  const back = readHash(h);
  assert.equal(back.src, src);
  assert.deepEqual([...back.settings.hidden], ['A']);
});

test('no src, no src part', () => {
  assert.equal(hashOf({ settings: settings() }), '');
  assert.equal(hashOf({ settings: settings({ mode: 'all' }), view: { x: 1, y: 2, w: 3, h: 4 } }), '#through=all&view=1,2,3,4');
});

test('the address names the file only', () => {
  assert.equal(addressOf('sub dir/a&b.dot'), '#src=sub%20dir/a%26b.dot');
  assert.equal(addressOf(null), '');
});

test('routing settings round-trip; wrong ones are ignored', () => {
  const h = hashOf({ settings: settings({ splines: 'octilinear', pull: 20, exits: 'octilinear' }) });
  assert.equal(h, '#splines=octilinear&pull=20&exits=octilinear');
  const back = readHash(h).settings;
  assert.deepEqual([back.splines, back.pull, back.exits], ['octilinear', 20, 'octilinear']);
  const bad = readHash('#splines=curved&pull=80&exits=yes').settings;
  assert.deepEqual([bad.splines, bad.pull, bad.exits], [null, null, null]);
});

test('theme, notes and labels: named either way, else open and filled in from the reader\'s own', () => {
  assert.equal(hashOf({ settings: settings({ theme: 'dark', notes: true, labels: false }) }), '#theme=dark&notes=on&labels=off');
  const own = { theme: 'light', notes: false, labels: false };
  const named = fillIn(readHash('#theme=dark&notes=on&labels=on').settings, own);
  assert.deepEqual([named.theme, named.notes, named.labels], ['dark', true, true]);
  const open = fillIn(readHash('#theme=nope&notes=maybe&hide=A').settings, own);
  assert.deepEqual([open.theme, open.notes, open.labels, [...open.hidden]], ['light', false, false, ['A']]);
});

test('what is picked round-trips, ids with commas and spaces too', () => {
  const pick = { scenario: null, lines: ['A', 'b,c'], nodes: ['desk', 'my note', 'cluster_x'] };
  const h = hashOf({ settings: settings(), pick });
  assert.equal(h, '#lines=A,b%2Cc&nodes=desk,my%20note,cluster_x');
  assert.deepEqual(readHash(h).pick, pick);
  assert.deepEqual(readHash('#src=a.dot').pick, { scenario: null, lines: [], nodes: [] });
  const scenario = { scenario: 'lost & found', lines: [], nodes: ['hint'] };
  assert.equal(hashOf({ settings: settings(), pick: scenario }), '#scenario=lost%20%26%20found&nodes=hint');
  assert.deepEqual(readHash('#scenario=lost%20%26%20found&nodes=hint').pick, scenario);
});

test('each part of a link can be left out by itself, and all but the file', () => {
  const full = '#src=a.dot&hide=A&through=all&theme=dark&notes=on&labels=off&splines=octilinear&pull=20&exits=octilinear&scenario=lost&lines=B&nodes=desk&view=1,2,3,4';
  const link = readHash(full);
  assert.equal(hashOf(trimLink(link, [])), full);
  const gone = { scenario: '&scenario=lost', lines: '&lines=B', nodes: '&nodes=desk', hide: '&hide=A', view: '&view=1,2,3,4', through: '&through=all', routing: '&splines=octilinear&pull=20&exits=octilinear', theme: '&theme=dark', notes: '&notes=on', labels: '&labels=off' };
  assert.deepEqual(Object.keys(gone).sort(), [...LINK_PARTS].sort());
  for (const [part, text] of Object.entries(gone)) assert.equal(hashOf(trimLink(link, [part])), full.replace(text, ''), part);
  assert.equal(hashOf(trimLink(link, LINK_PARTS)), '#src=a.dot');
  assert.equal(hashOf(link), full, 'the link itself is left as it is');
});

test('what is wrong, unknown or empty is ignored, the rest is read', () => {
  assert.deepEqual(readHash(''), plainLink());
  assert.deepEqual(readHash('#a&=b&&nope=1&constructor=1&through=both&notes=constructor&labels=&theme=toString&pull=1e1&pull=-1&view=1,2,3&view=1,2,0,4&view=1,2,3,4,5&view=a,b,c,d'), plainLink());
  assert.deepEqual(readHash('#nope=1&hide=A,,B&view=1,2'), { ...plainLink(), settings: { ...plainSettings(), hidden: new Set(['A', 'B']) } });
});

test('a link with only some parts can be written', () => {
  assert.equal(hashOf({}), '');
  assert.equal(hashOf({ src: 'a.dot', settings: { splines: 'ortho', pull: undefined } }), '#src=a.dot&splines=ortho');
});

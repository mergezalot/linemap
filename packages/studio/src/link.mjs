// A link to a map: the URL hash, read and written. It can name the file, every view setting, what is
// picked and the view rectangle, so it opens the map as it was seen:
//   #src=flows/a.dot&hide=A,B&through=all&theme=dark&notes=off&labels=off
//   &splines=octilinear&pull=20&exits=octilinear&scenario=lost&lines=C,D&nodes=desk,hint&view=x,y,w,h
// The page reads such a link once, then the address names only the file (`addressOf`): nothing done
// on the map changes it. Share (share.mjs) writes the full one.
//
// As an object, a link is { src, settings, pick, view }. PARAMS has a row for each thing the hash can
// name; reading, writing and leaving out all follow from it, so a new one needs its row here and,
// to be shared, one in share.mjs. A row:
//   in     the group of the link it is in (none: the link itself); as: its name there, if not the key
//   none   its value where the hash does not name it
//   read   text -> value; undefined: malformed or unknown, which is ignored
//   write  value -> text; null: nothing to write
//   part   what it is left out with, if not by itself (`trimLink`); null: always there

import { THEME_NAMES, SPLINES, EXITS, PULL_MAX } from '@linemap/core';

const enc = (s) => encodeURIComponent(s);
// a src stays readable: / and : as they are
const encSrc = (s) => enc(s).replace(/%2F/gi, '/').replace(/%3A/gi, ':');
const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const readIds = (v) => v.split(',').filter(Boolean).map(dec);
const writeIds = (ids) => [...ids].map(enc).join(',') || null;

// the kinds of value
const ids = { none: () => [], read: readIds, write: writeIds };
const idSet = { none: () => new Set(), read: (v) => new Set(readIds(v)), write: writeIds };
const oneOf = (names, none = null) => ({ none: () => none, read: (v) => (names.includes(v) ? v : undefined), write: (v) => (v === none ? null : v) });
const onOff = { none: () => null, read: (v) => (v === 'on' ? true : v === 'off' ? false : undefined), write: (v) => (v == null ? null : v ? 'on' : 'off') };
const number = (max) => ({ none: () => null, read: (v) => (/^\d+(\.\d+)?$/.test(v) && Number(v) <= max ? Number(v) : undefined), write: (v) => (v == null ? null : String(v)) });
const rect = {
  none: () => null,
  read: (v) => {
    const [x, y, w, h, ...more] = v.split(',').map(Number);
    return !more.length && [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0 ? { x, y, w, h } : undefined;
  },
  write: (r) => r && [r.x, r.y, r.w, r.h].map((n) => Math.round(n)).join(','),
};

// In the order they are written. The settings are null where the DOT file decides; the theme, notes
// (off: a badge for each in its node) and labels are the reader's where a link does not name them
// (`fillIn` in state.mjs). `src` is in the hash, not the query, so it works in pages with baked-in
// flows too: hosts such as Notion put their own ?src= into the query. Picked are the scenario
// selected, the lines pinned, and the nodes, notes and containers outlined (a note folded into a
// badge: open); with a scenario, those besides its own.
const PARAMS = {
  src: { part: null, none: () => null, read: (v) => dec(v) || null, write: (v) => (v ? encSrc(v) : null) },
  hide: { in: 'settings', as: 'hidden', ...idSet },
  through: { in: 'settings', as: 'mode', ...oneOf(['file', 'all', 'none'], 'file') },
  theme: { in: 'settings', ...oneOf(THEME_NAMES) },
  notes: { in: 'settings', ...onOff },
  labels: { in: 'settings', ...onOff },
  splines: { in: 'settings', part: 'routing', ...oneOf(SPLINES) },
  pull: { in: 'settings', part: 'routing', ...number(PULL_MAX) },
  exits: { in: 'settings', part: 'routing', ...oneOf(EXITS) },
  scenario: { in: 'pick', none: () => null, read: (v) => dec(v) || null, write: (v) => (v ? enc(v) : null) },
  lines: { in: 'pick', ...ids },
  nodes: { in: 'pick', ...ids },
  view: rect,
};
const ROWS = Object.entries(PARAMS).map(([key, row]) => ({ key, as: key, part: key, ...row }));
const placeOf = (link, row) => (row.in ? link[row.in] : link);

// A link that names nothing.
export function plainLink() {
  const link = {};
  for (const row of ROWS) {
    if (row.in) link[row.in] ??= {};
    placeOf(link, row)[row.as] = row.none();
  }
  return link;
}
// Nothing chosen: all as the file says.
export const plainSettings = () => plainLink().settings;
export const noPick = () => plainLink().pick;

// Hash -> link. What it does not name, or names wrongly, is as in plainLink.
export function readHash(hash = location.hash) {
  const link = plainLink();
  for (const text of hash.replace(/^#/, '').split('&')) {
    const i = text.indexOf('=');
    const row = i > 0 && ROWS.find((r) => r.key === text.slice(0, i));
    const value = row ? row.read(text.slice(i + 1)) : undefined;
    if (value !== undefined) placeOf(link, row)[row.as] = value;
  }
  return link;
}

// Link -> hash, for readHash. A link may have only some of its parts.
export function hashOf(link) {
  const parts = ROWS.map((row) => [row.key, row.write(placeOf(link, row)?.[row.as] ?? row.none())]).filter(([, text]) => text != null);
  return parts.length ? `#${parts.map((p) => p.join('=')).join('&')}` : '';
}

// What a link can have besides the file, each to be left out on its own, and a link without some.
export const LINK_PARTS = [...new Set(ROWS.map((row) => row.part).filter(Boolean))];
export function trimLink(link, leftOut) {
  const out = { ...link, settings: { ...link.settings }, pick: { ...link.pick } };
  for (const row of ROWS) if (leftOut.includes(row.part)) placeOf(out, row)[row.as] = row.none();
  return out;
}

// The page here, opened with a link.
export const urlOf = (link) => location.href.split('#')[0] + hashOf(link);

// The hash the address bar keeps: the file, and nothing else.
export const addressOf = (src) => hashOf({ src });

// Puts it there, in place of what is there now (no history entry).
export function setAddress(src) {
  const h = addressOf(src);
  if (h === location.hash) return;
  try { history.replaceState(null, '', location.pathname + location.search + h); } catch { /* sandboxed pages */ }
}

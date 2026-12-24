// The view settings that change the drawing (hidden lines, lines through nodes, the theme, notes
// and line labels off, how lines are routed), and the URL hash. A link's hash can name them all,
// with the file, the view rectangle and what is picked, so it opens the map as it was seen:
//   #src=flows/a.dot&hide=A,B&through=all&theme=dark&notes=off&labels=off
//   &splines=octilinear&pull=20&exits=octilinear&lines=C,D&nodes=desk,hint&view=x,y,w,h
// The page reads such a link once, then the address names only the file (`addressOf`): nothing done
// on the map changes it. Share (main.mjs) writes the full one (`hashOf`), less what is left out
// there (`trimLink`).
// theme null = the DOT file's own theme, else minimal. notes: true shows them; false lays the map
// out without them and puts a badge for each in its node. labels: false leaves out the
// labels on the lines. `src` is in the hash, not the query, so
// it works in pages with baked-in flows too: hosts such as Notion put their own ?src= into the
// query. splines null = the DOT file's own `splines`; any of SPLINES overrides it.
// pull (0 to PULL_MAX) and exits (one of EXITS): null = the file's.
// lines and nodes are what is picked: the lines pinned, and the nodes, notes and containers
// outlined (a note folded into a badge: open).

import { THEME_NAMES, SPLINES, EXITS, PULL_MAX } from '@linemap/core';

const MODES = ['file', 'all', 'none'];

// Nothing chosen: all as the file says. theme, notes and labels null: open, see `fillIn`.
export const plainSettings = () => ({ hidden: new Set(), mode: 'file', theme: null, notes: null, labels: null, splines: null, pull: null, exits: null });
// The theme, notes and labels are the reader's own habit, kept from visit to visit: where a link
// does not name them, they are those of `own`.
export const fillIn = (settings, own) => ({ ...settings, theme: settings.theme ?? own.theme, notes: settings.notes ?? own.notes, labels: settings.labels ?? own.labels });

// One settings object, replaced (never mutated) on every change, and one change event.
export function createState(initial) {
  let settings = initial;
  const listeners = new Set();
  return {
    get: () => settings,
    set(patch) {
      settings = { ...settings, ...patch };
      for (const fn of listeners) fn(settings);
    },
    onChange(fn) { listeners.add(fn); },
  };
}

const enc = (s) => encodeURIComponent(s);
// a src stays readable: / and : as they are
const encSrc = (s) => enc(s).replace(/%2F/gi, '/').replace(/%3A/gi, ':');
const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const ids = (v) => v.split(',').filter(Boolean).map(dec);

// Hash -> { src, settings, pick: { lines, nodes }, view }; settings it does not name are as in
// plainSettings. Unknown or malformed parts are ignored.
export function readHash(hash = location.hash) {
  const settings = plainSettings();
  const pick = { lines: [], nodes: [] };
  let view = null, src = null;
  for (const part of hash.replace(/^#/, '').split('&')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const [k, v] = [part.slice(0, i), part.slice(i + 1)];
    if (k === 'src') src = dec(v) || null;
    else if (k === 'hide') settings.hidden = new Set(ids(v));
    else if (k === 'through' && MODES.includes(v)) settings.mode = v;
    else if (k === 'theme' && THEME_NAMES.includes(v)) settings.theme = v;
    else if (k === 'splines' && SPLINES.includes(v)) settings.splines = v;
    else if (k === 'pull' && /^\d+(\.\d+)?$/.test(v) && Number(v) <= PULL_MAX) settings.pull = Number(v);
    else if (k === 'exits' && EXITS.includes(v)) settings.exits = v;
    else if ((k === 'notes' || k === 'labels') && (v === 'on' || v === 'off')) settings[k] = v === 'on';
    else if (k === 'lines' || k === 'nodes') pick[k] = ids(v);
    else if (k === 'view') {
      const n = v.split(',').map(Number);
      if (n.length === 4 && n.every(Number.isFinite) && n[2] > 0 && n[3] > 0) view = { x: n[0], y: n[1], w: n[2], h: n[3] };
    }
  }
  return { src, settings, pick, view };
}

// What a link has besides the file, by what can be left out of it, each on its own: { part: the link
// without it }.
const without = (...keys) => (link) => {
  const plain = plainSettings();
  return { ...link, settings: { ...link.settings, ...Object.fromEntries(keys.map((k) => [k, plain[k]])) } };
};
const PARTS = {
  lines: (link) => ({ ...link, pick: { ...link.pick, lines: [] } }),
  nodes: (link) => ({ ...link, pick: { ...link.pick, nodes: [] } }),
  hide: without('hidden'),
  view: (link) => ({ ...link, view: null }),
  through: without('mode'),
  routing: without('splines', 'pull', 'exits'),
  theme: without('theme'),
  notes: without('notes'),
  labels: without('labels'),
};
export const LINK_PARTS = Object.keys(PARTS);
export const trimLink = (link, leftOut) => [...leftOut].reduce((l, part) => PARTS[part](l), link);

// The full hash of a link, for readHash. Settings that are null, or as in the file, are left out.
export function hashOf({ src = null, settings, pick = { lines: [], nodes: [] }, view = null }) {
  const parts = [];
  const list = (k, v) => { if (v.length) parts.push(`${k}=${v.map(enc).join(',')}`); };
  const onOff = (k) => { if (settings[k] != null) parts.push(`${k}=${settings[k] ? 'on' : 'off'}`); };
  if (src) parts.push(`src=${encSrc(src)}`);
  list('hide', [...settings.hidden]);
  if (settings.mode !== 'file') parts.push(`through=${settings.mode}`);
  if (settings.theme) parts.push(`theme=${settings.theme}`);
  onOff('notes');
  onOff('labels');
  if (settings.splines) parts.push(`splines=${settings.splines}`);
  if (settings.pull != null) parts.push(`pull=${settings.pull}`);
  if (settings.exits) parts.push(`exits=${settings.exits}`);
  list('lines', pick.lines);
  list('nodes', pick.nodes);
  if (view) parts.push(`view=${[view.x, view.y, view.w, view.h].map((v) => Math.round(v)).join(',')}`);
  return parts.length ? `#${parts.join('&')}` : '';
}

// The hash the address bar keeps: the file, and nothing else.
export const addressOf = (src) => (src ? `#src=${encSrc(src)}` : '');

// Puts it there, in place of what is there now (no history entry).
export function setAddress(src) {
  const h = addressOf(src);
  if (h === location.hash) return;
  try { history.replaceState(null, '', location.pathname + location.search + h); } catch { /* sandboxed pages */ }
}

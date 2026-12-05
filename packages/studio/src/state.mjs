// The view settings that change the drawing (hidden lines, lines through nodes, the theme, notes
// off, how lines are routed) and the URL hash that carries them, plus the file and the view
// rectangle, so a link shows the same map:
//   #src=flows/a.dot&hide=A,B&through=all&theme=dark&notes=off&splines=octilinear&routing=transit
//   &pull=20&corners=on&view=x,y,w,h
// theme null = the DOT file's own theme, else minimal. notes: true shows them; false lays the map
// out without them and puts a badge for each in its node. `src` is in the hash, not the query, so
// it works in pages with baked-in flows too: hosts such as Notion put their own ?src= into the
// query. splines null = the DOT file's own `splines`; any of SPLINES overrides it. routing (a
// preset of ROUTINGS), pull (0 to PULL_MAX) and corners (true or false): null = the file's;
// a routing here starts afresh from the preset, pull and corners here change it. The hash is
// written with history.replaceState (no history spam).

import { THEME_NAMES, SPLINES, ROUTINGS, PULL_MAX } from '@linemap/core';

const MODES = ['file', 'all', 'none'];

const emptySettings = () => ({ hidden: new Set(), mode: 'file', theme: null, notes: true, splines: null, routing: null, pull: null, corners: null });

// One settings object, replaced (never mutated) on every change, and one change event.
export function createState(initial = emptySettings()) {
  let settings = initial;
  const listeners = new Set();
  return {
    get: () => settings,
    set(patch) {
      settings = { ...settings, ...patch };
      for (const fn of listeners) fn(settings);
    },
    reset() { this.set(emptySettings()); },
    onChange(fn) { listeners.add(fn); },
  };
}

const enc = (s) => encodeURIComponent(s);
// a src stays readable: / and : as they are
const encSrc = (s) => enc(s).replace(/%2F/gi, '/').replace(/%3A/gi, ':');
const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

// Hash -> { settings, view, src, given }; given: the settings the hash names. Unknown or
// malformed parts are ignored.
export function readHash(hash = location.hash) {
  const settings = emptySettings();
  const given = new Set();
  let view = null, src = null;
  for (const part of hash.replace(/^#/, '').split('&')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const [k, v] = [part.slice(0, i), part.slice(i + 1)];
    if (k === 'src') src = dec(v) || null;
    else if (k === 'hide') settings.hidden = new Set(v.split(',').filter(Boolean).map(dec));
    else if (k === 'through' && MODES.includes(v)) settings.mode = v;
    else if (k === 'theme' && THEME_NAMES.includes(v)) settings.theme = v;
    else if (k === 'splines' && SPLINES.includes(v)) settings.splines = v;
    else if (k === 'routing' && Object.hasOwn(ROUTINGS, v)) settings.routing = v;
    else if (k === 'pull' && /^\d+(\.\d+)?$/.test(v) && Number(v) <= PULL_MAX) settings.pull = Number(v);
    else if (k === 'corners' && (v === 'on' || v === 'off')) settings.corners = v === 'on';
    else if (k === 'notes' && (v === 'on' || v === 'off')) { settings.notes = v === 'on'; given.add('notes'); }
    else if (k === 'view') {
      const n = v.split(',').map(Number);
      if (n.length === 4 && n.every(Number.isFinite) && n[2] > 0 && n[3] > 0) view = { x: n[0], y: n[1], w: n[2], h: n[3] };
    }
  }
  return { settings, view, src, given };
}

export function hashOf(settings, view, src = null) {
  const parts = [];
  if (src) parts.push(`src=${encSrc(src)}`);
  if (settings.hidden.size) parts.push(`hide=${[...settings.hidden].map(enc).join(',')}`);
  if (settings.mode !== 'file') parts.push(`through=${settings.mode}`);
  if (settings.theme) parts.push(`theme=${settings.theme}`);
  if (!settings.notes) parts.push('notes=off');
  if (settings.splines) parts.push(`splines=${settings.splines}`);
  if (settings.routing) parts.push(`routing=${settings.routing}`);
  if (settings.pull != null) parts.push(`pull=${settings.pull}`);
  if (settings.corners != null) parts.push(`corners=${settings.corners ? 'on' : 'off'}`);
  if (view) parts.push(`view=${[view.x, view.y, view.w, view.h].map((v) => Math.round(v)).join(',')}`);
  return parts.length ? `#${parts.join('&')}` : '';
}

// Writes the hash; calls within `delay` ms of each other collapse into one write.
export function hashWriter(delay = 250) {
  let timer = 0;
  return (settings, view, src) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const h = hashOf(settings, view, src);
      if (h === location.hash || (!h && !location.hash)) return;
      try { history.replaceState(null, '', location.pathname + location.search + h); } catch { /* sandboxed pages */ }
    }, delay);
  };
}

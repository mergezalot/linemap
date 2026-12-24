// Share: a split button. A click copies a link to the map; the arrow lists what the link can have,
// each with a checkbox and what it is now.
import { LINK_PARTS, trimLink, urlOf } from './link.mjs';
import { copyText } from './actions.mjs';
import { createSplit } from './split.mjs';
import { esc } from './tooltip.mjs';

// The parts of a link (LINK_PARTS), as the menu lists them. `on`: ticked by default, which is what is
// picked or hidden, not how the map looks. now(link, say): what it is; null: the file has no such
// thing, so it is not listed. `say` has the names only the toolbar knows.
// (A scenario's own lines and boxes come with it, so only others count.)
const count = (ids, pick) => ids.length || (pick.scenario ? 'none besides' : 'none');
const onOff = (v) => (v == null ? null : v ? 'on' : 'off');
export const PARTS = {
  scenario: { label: 'Scenario', on: true, now: (l, say) => say.scenario(l.pick) },
  lines: { label: 'Selected lines', on: true, now: (l) => count(l.pick.lines, l.pick) },
  nodes: { label: 'Selected boxes and notes', on: true, now: (l) => count(l.pick.nodes, l.pick) },
  hide: { label: 'Hidden lines', on: true, now: (l) => l.settings.hidden.size || 'none' },
  view: { label: 'Zoom and position', now: (l) => (l.view ? 'as shown' : 'whole map') },
  through: { label: 'Lines through nodes', now: (l, say) => say.through(l.settings) },
  routing: { label: 'Line routing', now: (l, say) => say.routing(l.settings) },
  theme: { label: 'Theme', now: (l, say) => say.theme(l.settings) },
  notes: { label: 'Notes on or off', now: (l) => onOff(l.settings.notes) },
  labels: { label: 'Labels on or off', now: (l) => onOff(l.settings.labels) },
};

// Which parts are ticked. Only what is ticked otherwise than by default is kept ({ part: ticked }),
// for the next visit too, so a reset forgets it all.
const KEY = 'linemap:share';
export function createTicks(store) {
  const byDefault = (part) => !!PARTS[part].on;
  let own = Object.fromEntries(Object.entries(store.get(KEY) ?? {})
    .filter(([part, on]) => LINK_PARTS.includes(part) && on === !byDefault(part)));
  const keep = (next) => { own = next; store.set(KEY, own); };
  const has = (part) => own[part] ?? byDefault(part);
  return {
    has,
    set(part, on) {
      const { [part]: _, ...rest } = own;
      keep(on === byDefault(part) ? rest : { ...rest, [part]: on });
    },
    reset: () => keep({}),
    isDefault: () => !Object.keys(own).length,
    leftOut: () => LINK_PARTS.filter((part) => !has(part)),
  };
}

// getLink(): the link with all of it, or null where none can open the map. edited(): whether the map
// has edits that only this page has. onShare() is told of a click on the button, onOpen() when the
// menu opens.
export function createShare(root, { getLink, say, edited, toast, store, onShare, onOpen }) {
  const ticks = createTicks(store);
  const menu = root.querySelector('.menu');

  async function copy() {
    const link = getLink();
    if (!link) { toast('No link can open this map: only this page has it. Download it instead'); return; }
    const leftOut = ticks.leftOut();
    if (!(await copyText(urlOf(trimLink(link, leftOut))))) toast('The browser did not let the page copy the link');
    else toast(edited() ? 'Link copied, but without your edits: only this page has them' : leftOut.length ? 'Link copied' : 'Link copied: it opens the map as you see it');
  }

  const row = (link) => ([part, p]) => {
    const now = p.now(link, say);
    return now == null ? '' : `<label class="item"><input type="checkbox" value="${part}"${ticks.has(part) ? ' checked' : ''}><span class="nm">${p.label}</span><span class="when">${esc(String(now))}</span></label>`;
  };
  const split = createSplit(root, {
    onMain: () => { onShare(); copy(); },
    renderMenu: () => {
      const link = getLink();
      if (!link) return '<div class="hint">No link can open this map: only this page has it.</div>';
      return `<div class="head">The link has<button type="button" class="reset" title="Back to the default" aria-label="Back to the default"${ticks.isDefault() ? ' disabled' : ''}><svg class="icon small"><use href="#i-close"/></svg></button></div>${Object.entries(PARTS).map(row(link)).join('')}`;
    },
    onOpen,
  });
  // (the menu stays open, so it is brought up to date)
  function sync() {
    for (const box of menu.querySelectorAll('input')) box.checked = ticks.has(box.value);
    menu.querySelector('.reset').disabled = ticks.isDefault();
  }
  menu.addEventListener('change', (e) => { ticks.set(e.target.value, e.target.checked); sync(); });
  menu.addEventListener('click', (e) => {
    if (!e.target.closest('.reset')) return;
    ticks.reset();
    sync();
    menu.querySelector('input').focus(); // (the button is disabled now)
  });

  return { copy, close: split.close };
}

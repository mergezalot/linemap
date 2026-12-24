// Boot and wiring: every module gets the elements and callbacks it needs; none reaches into
// another's DOM. Flow: source -> pipeline (with the state's settings) -> map, legend, search.
// The source sidebar (sourcepanel.mjs) shows the source's text and commits what is typed in it
// through the editor (one undo step a pause), so it saves and dirties as a map edit does.
// Its selection and the map's follow each other (below "source <-> map"): what is selected on the
// map (edit mode), or clicked last (view mode: a node, note, bundle or line, container title,
// legend row), has its statements marked in the text; the caret put on a statement selects that
// thing on the map (edit mode) or pins its lines and outlines it (view mode).
import { statementsOf, markColor, THEMES, THEME_NAMES, DEFAULT_THEME, PALETTE, SPLINES, EXITS, DEFAULT_ROUTING, PULL_MAX } from '@linemap/core';
import { createState, readHash, hashOf, setAddress, plainSettings, fillIn, trimLink, LINK_PARTS } from './state.mjs';
import { createPipeline } from './pipeline.mjs';
import { createSource, isHttp, store } from './source.mjs';
import { createViewport } from './viewport.mjs';
import { createTooltip, esc } from './tooltip.mjs';
import { createHighlight } from './highlight.mjs';
import { createLegend } from './legend.mjs';
import { createSearch } from './search.mjs';
import { createEditor } from './editor.mjs';
import { createSourcePanel } from './sourcepanel.mjs';
import { createSplit } from './split.mjs';
import { download, copyText, askLabel, askLines, askNote, askConfirm, toaster } from './actions.mjs';

const $ = (id) => document.getElementById(id);
// All page elements are looked up now, before any map is inserted: ids from the DOT file end up
// as element ids in the SVG and could shadow ours.
const el = {
  toolbar: document.querySelector('.toolbar'),
  fileName: $('file-name'), recent: $('recent'), sourcePanel: $('source-panel'),
  through: $('through'), notes: $('notes'), labels: $('labels'), splines: $('splines'), theme: $('theme'), themeBtn: $('theme-btn'), fancy: $('fancy'),
  search: $('search'), results: $('results'), download: $('download'), downloadMenu: $('download-menu'), share: $('share'), helpBtn: $('help-btn'),
  menuBtn: $('menu-btn'), more: $('tb-more'),
  banner: $('banner'), stage: $('stage'), map: $('map'), empty: $('empty'), busy: $('busy'), legend: $('legend'),
  zoomIn: $('zoom-in'), zoomOut: $('zoom-out'), zoomFit: $('zoom-fit'),
  tooltip: $('tooltip'), toast: $('toast'), drop: $('drop'), fileInput: $('file-input'),
  help: $('help'),
  flows: $('linemap-flows'),
  edit: $('edit'), editBar: $('edit-bar'), editHint: $('edit-hint'), editAdd: $('edit-add'), editDelete: $('edit-delete'), editDeleteAll: $('edit-delete-all'), editLines: $('edit-lines'), editText: $('edit-text'),
  editPin: $('edit-pin'), editUnpin: $('edit-unpin'),
  editAlign: $('edit-align'), alignMenu: $('align-menu'), editGroup: $('edit-group'), editMerge: $('edit-merge'), editSplit: $('edit-split'), editUngroup: $('edit-ungroup'), editUndo: $('edit-undo'), editRedo: $('edit-redo'),
  labelDialog: $('label-dialog'), noteDialog: $('note-dialog'), linesDialog: $('lines-dialog'), confirmDialog: $('confirm-dialog'),
};

// The toolbar wraps on narrow screens; the stage starts below it.
new ResizeObserver(() => document.documentElement.style.setProperty('--tb-h', `${el.toolbar.offsetHeight}px`)).observe(el.toolbar);

// Labels fold away when the toolbar would not fit with them: fonts differ in width, so no fixed
// breakpoint knows when that is. The file name gives way first, down to FILE_MIN px (or its own
// width); squeezed below that, the labels go. Narrow screens fold the controls into a menu instead.
const FILE_MIN = 120;
const narrow = matchMedia('(max-width: 860px)');
let fitQueued = false;
function fitToolbar() {
  fitQueued = false;
  const tb = el.toolbar, name = el.fileName.querySelector('.name');
  tb.classList.remove('snug', 'compact');
  if (narrow.matches) return;
  // first the search field gets narrower, then the labels go
  for (const step of ['snug', 'compact']) if (name.clientWidth < Math.min(name.scrollWidth, FILE_MIN)) tb.classList.add(step);
}
const queueFit = () => { if (!fitQueued) { fitQueued = true; requestAnimationFrame(fitToolbar); } };
new ResizeObserver(queueFit).observe(el.toolbar);
new MutationObserver(queueFit).observe(el.toolbar, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
narrow.addEventListener('change', queueFit);

const toast = toaster(el.toast);
// flows baked into the page (build --embed)
let embedded = [];
try { embedded = JSON.parse(el.flows.textContent).filter((f) => typeof f?.text === 'string'); } catch { /* none */ }
// The page can be downloaded with the flow (or its baked-in flows, edited) in it: the page as it
// came, with an empty flows slot, kept before anything changes it (filled as `linemap export`
// fills it). A page without the slot (not a built one) cannot.
const SLOT = '<script type="application/json" id="linemap-flows">[]</script>';
el.flows.textContent = '[]';
let pageHtml = `<!doctype html>\n${document.documentElement.outerHTML}`;
if (!pageHtml.includes(SLOT)) pageHtml = null;
el.flows.remove();

// ---------- state ----------
const initial = readHash();
// the theme last picked here, and notes and line labels on or off as last switched here: used
// unless the link names them
const THEME_KEY = 'linemap.theme';
const NOTES_KEY = 'linemap:notes';
const LABELS_KEY = 'linemap:labels';
function remembered() {
  const flag = (key) => (typeof store.get(key) === 'boolean' ? store.get(key) : true);
  let theme = null;
  try { const t = localStorage.getItem(THEME_KEY); if (THEME_NAMES.includes(t)) theme = t; } catch { /* no storage */ }
  return { theme, notes: flag(NOTES_KEY), labels: flag(LABELS_KEY) };
}
const state = createState(fillIn(initial.settings, remembered()));
let pendingView = initial.view;  // applied to the first map
let pendingPick = initial.pick;  // what a link picks, once its map is shown
let pendingPin = null;           // line to pin once the next map is shown (search on a hidden line)
let shown = null;                // { model, base, svg, theme } on screen
let loadedOnce = false;
let keepBanner = false;          // the next map leaves the error banner up
// What a link names the file by: its URL, only where it can be fetched again; a baked-in flow, by
// its name, everywhere (it needs no fetch). null: only this page has it.
const linkSrc = () => {
  const cur = source.current();
  if (cur?.flow != null) return cur.name;
  return isHttp() ? cur?.src ?? null : null;
};
// what a #src= names: a baked-in flow by its name, else a URL to fetch
function openSrc(src) {
  const i = source.flowNamed(src);
  if (i < 0) return source.loadUrl(src);
  source.loadEmbedded(i);
  return Promise.resolve(true);
}
let linked = null; // the #src= link typed or clicked (readHash), for the file it opens

// ---------- map ----------
const tooltip = createTooltip(el.tooltip);
const viewport = createViewport({
  stage: el.stage,
  avoid: () => {
    if (el.legend.hidden) return null;
    const r = el.legend.getBoundingClientRect(), st = el.stage.getBoundingClientRect();
    return { x0: r.left - st.left, y0: r.top - st.top, x1: r.right - st.left, y1: r.bottom - st.top };
  },
  onChange: () => { highlight?.leave(); editor?.view(); closeAlign(); },
});
const highlight = createHighlight({
  host: el.map, tooltip,
  // no hover focus or tooltips while editing
  isPanning: () => viewport.isPanning() || !!editor?.on(),
  onPinChange: (ids) => legend.setPinned(ids),
  // (the editor outlines what is selected itself)
  canOutline: () => !editor?.on(),
});
const legend = createLegend({
  el: el.legend, markColor,
  collapsed: innerWidth < 640,
  onToggle: (id) => { const h = new Set(state.get().hidden); h.has(id) ? h.delete(id) : h.add(id); state.set({ hidden: h }); },
  onSolo: (id) => {
    const others = shown.base.lines.map((l) => l.id).filter((x) => x !== id);
    const { hidden } = state.get();
    const soloed = hidden.size === others.length && others.every((x) => hidden.has(x));
    state.set({ hidden: soloed ? new Set() : new Set(others) });
  },
  onShowAll: () => state.set({ hidden: new Set() }),
  onHideAll: () => state.set({ hidden: new Set(shown.base.lines.map((l) => l.id)) }),
  onHover: (ids) => highlight.hoverLines(ids),
});
// a pick from the toolbar's search also brings its statement into view in the source, if open
const search = createSearch({ input: el.search, list: el.results, onSelect: (e) => { select(e); caretToStatement(e, { focus: false }); } });
const editor = createEditor({
  host: el.map,
  getText: () => source.current()?.text ?? '',
  commit: (text) => source.edit(text),
  // a drag draws the map as it would be; the source keeps its text until the drop
  preview: (text) => pipeline.request(text, state.get(), { carry: true, preview: true }),
  check: (text) => pipeline.check(text, state.get()),
  cancelPreview: () => run({ carry: true }),
  toast: (msg) => toast(msg),
  askLabel: (opts) => askLabel(el.labelDialog, opts),
  askLines: (lines, checked, title, opts) => askLines(el.linesDialog, lines, checked, title, opts),
  askNote: (title, opts) => askNote(el.noteDialog, title, opts),
  askConfirm: (opts) => askConfirm(el.confirmDialog, opts),
  openAlign: (anchor) => toggleAlign(anchor),
  // (a selection made on the map: the caret on the same statement as before selects it again)
  onChange: () => { updateEditBar(); if (!caretPick) caretKey = null; syncMarks({ scroll: !caretPick }); },
});

// the DOT text beside the map: what is typed is checked as a map edit is, then committed by the
// editor (one undo step); the error otherwise, and nothing changes
const sourcePanel = createSourcePanel({
  panel: el.sourcePanel,
  store,
  commit(text) {
    const cur = source.current();
    if (!cur) return null;
    if (text === cur.text) return null;
    const err = pipeline.check(text, state.get());
    if (err) return err;
    editor.commitText(text);
    return null;
  },
  onToggle: (open) => { if (open) syncMarks({ scroll: 'always' }); },
  onCaret: (offset, text) => caretTo(offset, text),
  findMap: (q) => (shown ? search.match(q, 6).map((e) => ({ ...e, color: e.color && esc(e.color), html: search.marked(e.label, q) })) : []),
  onPickMap: (e) => { select(e); caretToStatement(e, { focus: true }); },
});
// the caret on the statement that declares a search entry (node, note, container or line), so
// typing goes on there; focus: into the text (else only scrolled to, for the next time it is used)
function caretToStatement(e, { focus }) {
  const cur = source.current();
  if (!cur || !sourcePanel.isOpen()) return;
  const kind = e.kind === 'container' ? 'group' : e.kind === 'note' ? 'node' : e.kind;
  const st = statements(cur.text).find((x) => x.kind === kind && x.id === e.id);
  if (st) sourcePanel.caretAt(st.start, { focus });
}
// a press on the map leaves the text, so Del and the other keys reach the map again (and what was
// typed is committed first)
el.stage.addEventListener('pointerdown', () => { if (document.activeElement === sourcePanel.textarea) sourcePanel.textarea.blur(); }, true);
const pipeline = createPipeline({ onResult: show });

// ---------- source <-> map ----------
// what each statement of a text is about (core's statementsOf), for the last text asked
let stmts = { text: null, list: [] };
function statements(text) {
  if (stmts.text !== text) {
    let list = [];
    try { list = statementsOf(text); } catch { /* not readable: nothing to mark */ }
    stmts = { text, list };
  }
  return stmts.list;
}
let caretPick = false; // the editor's selection is changing because of the caret: no scrolling
let caretKey = null;   // what the caret was on last
// what is selected on the map: [{ kind: 'node' | 'group' | 'line', id } | { kind: 'edge', from, to }]
function picked() {
  if (!editor.on()) return [];
  const s = editor.selection();
  if (!s) return [];
  if (s.kind === 'node') return [{ kind: 'node', id: s.id }];
  if (s.kind === 'group') return [{ kind: 'group', id: s.id }];
  if (s.kind === 'nodes') return s.ids.map((id) => ({ kind: 'node', id }));
  return [{ kind: 'edge', from: s.from, to: s.to }];
}
// the lines to mark: the statements of each thing (strong), the edge statements naming a node or
// container (weak). Of a chain on several lines, only the stops they are about
const isTall = (st) => st.kind === 'edge' && st.stops.length > 2 && st.endLine > st.line;
function rangesFor(things, list) {
  const out = [];
  for (const st of list) {
    const hits = [];
    const hit = (weak, a = st, b = a) => hits.push({ line: a.line, endLine: b.endLine, weak });
    for (const t of things) {
      if (t.kind === 'edge') {
        if (st.kind !== 'edge' || !st.pairs.some(([a, b]) => a === t.from && b === t.to)) continue;
        if (!isTall(st)) hit(false);
        else st.stops.forEach((s, i) => { if (i && st.stops[i - 1].ids.includes(t.from) && s.ids.includes(t.to)) hit(false, st.stops[i - 1], s); });
      } else if (st.kind === t.kind && st.id === t.id) hit(false);
      else if (st.kind === 'edge' && st.ids.includes(t.id)) {
        if (!isTall(st)) hit(true);
        else for (const s of st.stops) if (s.ids.includes(t.id)) hit(true, s);
      }
    }
    // each line once, strong before weak
    hits.sort((a, b) => a.weak - b.weak);
    hits.forEach((h, i) => { if (!hits.slice(0, i).some((x) => x.line <= h.line && h.endLine <= x.endLine)) out.push(h); });
  }
  return out;
}
function syncMarks({ scroll = true } = {}) {
  if (!shown || !sourcePanel.isOpen()) return; // (no map yet: the source may not exist yet either)
  const cur = source.current();
  const things = cur ? picked() : [];
  // (scrolled to only when it is something else than marked before, or asked to (the panel opened))
  const key = things.map(keyOf).join();
  sourcePanel.mark(things.length ? rangesFor(things, statements(cur.text)) : [], { scroll: scroll && (key !== markedKey || scroll === 'always') });
  markedKey = key;
}
let markedKey = '';
// what the statement at `offset` is about: the smallest statement on the caret's line (one the caret
// is in, if several), a container's or line's block when nothing smaller is there; null: none
function thingAt(offset, text) {
  const line = text.slice(0, offset).split('\n').length;
  const inside = (st) => offset >= st.start && offset <= st.end;
  const size = (st) => st.endLine - st.line;
  const wraps = (st) => st.kind === 'group' || st.kind === 'line'; // has other statements in it
  const st = statements(text).filter((x) => x.line <= line && line <= x.endLine)
    .sort((a, b) => size(a) - size(b) || inside(b) - inside(a) || wraps(a) - wraps(b))[0];
  if (!st) return null;
  if (st.kind !== 'edge') return { kind: st.kind, id: st.id };
  // an edge statement: the edge to the stop on the caret's line, or else the first it makes, that is
  // on the map
  const on = ([a, b]) => shown?.model.edges.some((e) => e.from === a && e.to === b);
  const i = st.stops.findIndex((s, k) => k && line <= s.endLine);
  const here = i < 0 ? [] : st.stops[i - 1].ids.flatMap((a) => st.stops[i].ids.map((b) => [a, b]));
  const [from, to] = here.find(on) ?? st.pairs.find(on) ?? st.pairs[0];
  return { kind: 'edge', from, to };
}
const keyOf = (t) => (!t ? '' : t.kind === 'edge' ? `edge ${t.from} ${t.to}` : `${t.kind} ${t.id}`);
// the caret was put at `offset` of the text (the map's text): select or focus what is there
function caretTo(offset, text) {
  if (!shown || !editor.on() || text !== source.current()?.text) return;
  const t = thingAt(offset, text);
  if (keyOf(t) === caretKey) return;
  caretKey = keyOf(t);
  caretPick = true;
  try { editor.select(t?.kind === 'line' ? null : t); } finally { caretPick = false; }
}
let busyTimer = 0;
let freshNext = false; // the next run shows a different file: fit the view
function run(meta = {}) {
  const cur = source.current();
  if (!cur) return;
  if (freshNext) { meta = { ...meta, fresh: true }; freshNext = false; }
  clearTimeout(busyTimer);
  busyTimer = setTimeout(() => { el.busy.hidden = false; }, 150);
  pipeline.request(cur.text, state.get(), { preview: false, ...meta });
}

function clearMap() {
  setEditing(false);
  pendingView = viewport.getView();
  shown = null;
  el.map.innerHTML = '';
  legend.hide();
  search.index([]);
  updateToolbar();
}

function show(result, meta) {
  // results only arrive when no newer request is waiting
  clearTimeout(busyTimer);
  el.busy.hidden = true;
  // a map for a spot something is being dragged over that cannot be drawn: the last one stays
  if (!result.ok && meta.preview) return;
  if (!result.ok) {
    banner('Could not draw the map', result.error);
    // no stale map: it goes, the file stays open, and the next text that can be drawn (a save, an
    // edit in the source) comes back at the same view
    if (shown) clearMap(); else setEmpty(true);
    return;
  }
  if (keepBanner) keepBanner = false; else hideBanner();
  setEmpty(false);
  const keep = !!shown && !meta.fresh;
  el.map.innerHTML = result.svg;
  const svg = el.map.firstElementChild;
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  const [x, y, w, h] = svg.getAttribute('viewBox').split(/\s+/).map(Number);
  shown = { model: result.model, base: result.base, svg, theme: result.theme };
  applyTheme(result.theme);
  // the legend first: fitting keeps the map clear of it
  const counts = new Map();
  for (const e of result.base.edges) for (const l of e.lines) counts.set(l.id, (counts.get(l.id) ?? 0) + 1);
  legend.update(result.base.lines, counts, state.get().hidden, highlight.pinned());
  viewport.setContent(svg, { x, y, w, h }, { keep });
  if (pendingView) { viewport.setView(pendingView); pendingView = null; }
  highlight.index(svg, result.model);
  editor.index(svg, result.model);
  syncMarks({ scroll: false });
  if (pendingPick) { highlight.pick(pendingPick); pendingPick = null; }
  if (pendingPin) { highlight.pin([pendingPin]); zoomToLine(pendingPin); pendingPin = null; }

  search.index([
    ...result.model.nodes.map((n) => ({ kind: 'node', id: n.id, label: n.label })),
    ...result.model.groups.map((g) => ({ kind: 'container', id: g.id, label: g.label || g.id })),
    ...result.base.lines.map((l) => ({ kind: 'line', id: l.id, label: l.label, color: l.color })),
  ]);
  updateToolbar();
  if (editNext) { editNext = false; setEditing(true); }
  window.__linemap = { ms: Math.round(result.ms), lines: result.model.lines.length, edges: result.model.edges.length }; // for tests
}

// ---------- settings ----------
state.onChange(() => { run(); updateToolbar(); });

// one menu of the toolbar is open at a time: opening one closes the others
function closeMenus() {
  el.recent.hidden = true;
  for (const split of [throughSplit, themeSplit, splinesSplit, downloadSplit, shareSplit]) split.close();
}
// lines through nodes: a split button, a click goes on to the next mode, the arrow lists them
const THROUGH = {
  file: { label: 'As in file', title: 'Lines through nodes: as in the file', desc: 'Each node as its file says' },
  all: { label: 'Through all', title: 'Lines through nodes: through every box, queue and cylinder', desc: 'Lines run through every box, queue and cylinder' },
  none: { label: 'Through none', title: 'Lines through nodes: none, lines end at every node', desc: 'Lines end at every node' },
};
const MODES = Object.keys(THROUGH);
el.through.querySelector('.stack').innerHTML = MODES.map((m) => `<span data-m="${m}">${THROUGH[m].label}</span>`).join('');
const throughSplit = createSplit(document.getElementById('through-split'), {
  onMain: () => state.set({ mode: MODES[(MODES.indexOf(state.get().mode) + 1) % MODES.length] }),
  renderMenu: () => MODES.map((m) => `<button class="item" role="menuitemradio" aria-checked="${m === state.get().mode}" data-value="${m}"><svg class="icon"><use href="#i-through-${m}"/></svg><span class="txt"><span class="nm">${THROUGH[m].label}</span><span class="desc">${THROUGH[m].desc}</span></span><svg class="icon check"><use href="#i-check"/></svg></button>`).join(''),
  onPick: (m) => { if (m !== state.get().mode) state.set({ mode: m }); },
  onOpen: () => closeMenus(),
});
// notes on, or off: the map without them, a badge for each (hover one to read it, click to keep
// it open); remembered for the next visit
const toggleNotes = () => {
  const notes = !state.get().notes;
  store.set(NOTES_KEY, notes);
  state.set({ notes });
};
el.notes.addEventListener('click', toggleNotes);
// the labels on the lines, drawn or not; remembered likewise
const toggleLabels = () => {
  const labels = !state.get().labels;
  store.set(LABELS_KEY, labels);
  state.set({ labels });
};
el.labels.addEventListener('click', toggleLabels);
// How lines are routed: the CLI's three settings (splines, pull, exits), named as in the file, and
// above them three presets, which set them. As the file says until chosen here; what the file says
// drops the override. A split button: a click goes on to the next preset, the arrow opens the
// presets and the settings. pull and exits are for 8 directions (splines=octilinear) only.
const ROUTING = {
  manhattan: { icon: 'ortho', label: 'Manhattan', desc: '4 directions; lines run across and down only', set: { splines: 'ortho' } },
  zurich: { icon: 'octi', label: 'Zurich', desc: '8 directions; lines that go the same way run as one bundle', set: { splines: 'octilinear', ...DEFAULT_ROUTING } },
  tokyo: { icon: 'octi-trunks', label: 'Tokyo', desc: '8 directions, for exits as well; bundles keep together longer, part late', set: { splines: 'octilinear', pull: PULL_MAX, exits: 'octilinear' } },
};
const CUSTOM = { icon: 'octi', label: 'Custom' };
const PRESETS = Object.keys(ROUTING);
el.splines.querySelector('.stack').innerHTML = [...PRESETS.map((k) => [k, ROUTING[k].label]), ['custom', CUSTOM.label]].map(([k, l]) => `<span data-s="${k}">${l}</span>`).join('');
const fileRouting = () => ({ splines: shown?.base.splines ?? 'ortho', ...(shown?.base.routing ?? DEFAULT_ROUTING) });
// the settings in effect: the file's, changed by those chosen here
const effectiveRouting = () => {
  const s = state.get(), r = fileRouting();
  return { splines: s.splines ?? r.splines, pull: s.pull ?? r.pull, exits: s.exits ?? r.exits };
};
// whether any of them is chosen here
const ownRouting = () => ['splines', 'pull', 'exits'].some((k) => state.get()[k] != null);
// the preset that sets these settings, or null: changed by hand
const presetOf = (r) => PRESETS.find((k) => Object.entries(ROUTING[k].set).every(([key, v]) => r[key] === v)) ?? null;
const currentPreset = () => presetOf(effectiveRouting());
const nextPreset = () => PRESETS[(PRESETS.indexOf(currentPreset()) + 1) % PRESETS.length]; // after custom: the first
// Settings chosen here are kept only where they differ from the file's.
function setRouting(values) {
  const s = state.get(), f = fileRouting();
  const patch = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v === f[k] ? null : v]));
  if (Object.entries(patch).some(([k, v]) => s[k] !== v)) state.set(patch);
}
// A preset sets every setting; one it has no use for goes back to the file's.
const setPreset = (k) => setRouting({ ...fileRouting(), ...ROUTING[k].set });
const cyclePreset = () => setPreset(nextPreset());
const routingMenu = document.getElementById('splines-menu');
const presetItem = (k) => `<button class="item" role="menuitemradio" aria-checked="false" data-value="${k}"><svg class="icon"><use href="#i-${ROUTING[k].icon}"/></svg><span class="txt"><span class="nm">${ROUTING[k].label}</span><span class="desc">${ROUTING[k].desc}</span></span><svg class="icon check"><use href="#i-check"/></svg></button>`;
// a setting that is ortho or octilinear, with what that means beside its name
const DIRECTIONS = { ortho: '4 directions', octilinear: '8 directions' };
const kindRow = (name, label, kinds, title) => `<div class="tune-row" role="radiogroup" aria-label="${label}" title="${title}"><span class="nm">${label}</span><output id="${name}-out"></output>
        <span class="tune-kinds">${kinds.map((k) => `<label><input type="radio" name="${name}" value="${k}">${k}</label>`).join('')}</span></div>`;
const splinesSplit = createSplit(document.getElementById('splines-split'), {
  onMain: cyclePreset,
  renderMenu: () => `${PRESETS.map(presetItem).join('')}
    <hr><div class="tune" role="group" aria-label="Routing settings">
      ${kindRow('splines', 'Splines', SPLINES, 'The directions lines run in: 4, at right angles, or 8, at 45 degrees as well')}
      <label class="tune-row" title="How strongly lines keep to corridors others run in, before they part"><span class="nm">Pull</span><output id="pull-out"></output>
        <input id="pull" type="range" min="0" max="${PULL_MAX}" step="5"></label>
      ${kindRow('exits', 'Exits', EXITS, 'The directions lines leave boxes in: 4, by the sides, or 8, by the corners as well')}
    </div>`,
  onPick: setPreset,
  onOpen: () => { closeMenus(); syncRouting(); },
});
// the slider shows its value while it moves and lays the map out where it stops
routingMenu.addEventListener('input', (e) => { if (e.target.id === 'pull') routingMenu.querySelector('#pull-out').textContent = `${e.target.value}%`; });
routingMenu.addEventListener('change', (e) => {
  if (e.target.id === 'pull') setRouting({ pull: Number(e.target.value) });
  else if (e.target.type === 'radio') setRouting({ [e.target.name]: e.target.value });
});
// the open panel follows the settings: the preset checked, and each setting
function syncRouting() {
  if (!routingMenu.innerHTML) return; // not opened yet
  const cur = currentPreset(), r = effectiveRouting(), ortho = r.splines === 'ortho';
  for (const b of routingMenu.querySelectorAll('[data-value]')) {
    b.setAttribute('aria-checked', String(b.dataset.value === cur));
    const nm = b.querySelector('.nm');
    const file = b.dataset.value === presetOf(fileRouting());
    nm.innerHTML = `${ROUTING[b.dataset.value].label}${file ? ' <span class="faint">(file)</span>' : ''}`;
  }
  const pull = routingMenu.querySelector('#pull');
  pull.value = String(r.pull);
  routingMenu.querySelector('#pull-out').textContent = `${pull.value}%`;
  for (const b of routingMenu.querySelectorAll('[type="radio"]')) b.checked = b.value === r[b.name];
  for (const k of ['splines', 'exits']) routingMenu.querySelector(`#${k}-out`).textContent = DIRECTIONS[r[k]];
  // pull and exits: for 8 directions only
  for (const b of routingMenu.querySelectorAll('#pull, [name="exits"]')) {
    b.disabled = ortho;
    b.closest('.tune-row').classList.toggle('off', ortho);
  }
}
const hasNotes = () => !!(shown?.model.notes.length || shown?.model.hiddenNotes.length);
// (of the base model: hiding lines does not take the button away)
const hasLabels = () => !!shown?.base.edges.some((e) => e.label);
// theme menu: a swatch of each theme (background, a node outline, a line) and its name
const swatch = (n) => {
  const t = THEMES[n], pal = t.palette ?? PALETTE;
  return `<span class="tsw" style="background:${t.bg};border-color:${t.node.stroke === 'none' ? t.muted : t.node.stroke}"><i style="background:${pal[0]}"></i><i style="background:${pal[1]}"></i></span>`;
};
// One row per theme: the plain theme, and its `-fancy` variant (shadows, glows, moving arrows) as a
// sparkles button on the same row. Themes are paired by the name's suffix.
const FANCY = '-fancy';
const baseOf = (n) => (n.endsWith(FANCY) ? n.slice(0, -FANCY.length) : n);
const isFancy = (n) => n !== baseOf(n);
const BASES = THEME_NAMES.filter((n) => !isFancy(n));
const sparkles = '<svg class="icon sparkles"><use href="#i-sparkles"/></svg>';
el.theme.innerHTML = BASES.map((n) => {
  const fancy = THEMES[n + FANCY] ? `<button class="item fancy" role="menuitemradio" data-theme="${n + FANCY}" title="${esc(THEMES[n].label)}, fancy: shadows, glows and moving arrows (uses more CPU)" aria-label="${esc(THEMES[n].label)} fancy">${sparkles}</button>` : '';
  return `<div class="row" data-base="${n}"><button class="item" role="menuitemradio" data-theme="${n}">${swatch(n)}<span class="nm">${esc(THEMES[n].label)}</span></button>${fancy}</div>`;
}).join('');
const effectiveTheme = () => shown?.theme ?? state.get().theme ?? DEFAULT_THEME;
function setTheme(theme) {
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* no storage */ }
  if (theme !== state.get().theme) state.set({ theme });
}
// a split button: the theme list, and fancy switched on or off beside it
const themeSplit = createSplit(document.getElementById('theme-split'), {
  attr: 'theme',
  onMain: () => { const cur = effectiveTheme(), base = baseOf(cur); setTheme(isFancy(cur) ? base : base + FANCY); },
  onPick: setTheme,
  onOpen: () => closeMenus(),
});
const showThemes = (open) => { if (!open) themeSplit.close(); };
// The page around the map follows the theme: dark chrome for dark maps.
const luminance = (hex) => {
  const v = parseInt(String(hex).replace('#', ''), 16);
  return Number.isNaN(v) ? 1 : (0.2126 * ((v >> 16) & 255) + 0.7152 * ((v >> 8) & 255) + 0.0722 * (v & 255)) / 255;
};
function applyTheme(name) {
  const t = THEMES[name] ?? THEMES[DEFAULT_THEME];
  document.body.dataset.mapTheme = name;
  document.body.classList.toggle('ui-dark', luminance(t.bg) < 0.4);
  document.documentElement.style.setProperty('--map-bg', t.bg);
}
applyTheme(state.get().theme ?? DEFAULT_THEME);

function updateToolbar() {
  const { mode } = state.get();
  const next = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
  el.through.dataset.mode = mode;
  el.through.querySelector('use').setAttribute('href', `#i-through-${mode}`);
  for (const l of el.through.querySelectorAll('.stack > span')) l.classList.toggle('on', l.dataset.m === mode);
  el.through.title = `${THROUGH[mode].title}. Click: ${THROUGH[next].label.toLowerCase()}`;
  const theme = state.get().theme ?? effectiveTheme();
  for (const b of el.theme.querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.theme === theme));
  for (const r of el.theme.querySelectorAll('.row')) r.classList.toggle('on', r.dataset.base === baseOf(theme));
  const base = THEMES[baseOf(theme)] ? baseOf(theme) : theme;
  el.themeBtn.querySelector('.cur').innerHTML = `${swatch(base)}<span class="tl">${esc(THEMES[base]?.label ?? theme)}</span>`;
  // the sparkles beside it switch the fancy variant on and off, for themes that have one
  el.fancy.hidden = !THEMES[base + FANCY];
  el.fancy.setAttribute('aria-pressed', String(isFancy(theme)));
  el.fancy.title = isFancy(theme) ? 'Fancy: on (shadows, glows, moving arrows; uses more CPU). Click for plain' : 'Fancy: off. Click for shadows, glows and moving arrows (uses more CPU)';
  const preset = currentPreset(), look = preset ? ROUTING[preset] : CUSTOM, r = effectiveRouting();
  el.splines.dataset.splines = r.splines;
  el.splines.dataset.routing = preset ?? 'custom';
  el.splines.querySelector('use').setAttribute('href', `#i-${look.icon}`);
  for (const l of el.splines.querySelectorAll('.stack > span')) l.classList.toggle('on', l.dataset.s === (preset ?? 'custom'));
  const own = ownRouting();
  const detail = preset === 'manhattan' ? '' : ` (pull ${r.pull}%, exits ${r.exits})`;
  el.splines.title = `Line routing: ${look.label}${detail}${own ? '' : ', as in the file'}. Click: ${ROUTING[nextPreset()].label} (O)`;
  syncRouting();
  const { notes, labels } = state.get();
  el.notes.hidden = !hasNotes();
  el.notes.setAttribute('aria-pressed', String(notes));
  el.notes.title = notes ? 'Notes: shown. Click to draw the map without them, with a badge for each (N)' : 'Notes: off, a badge for each; hover one to read it, click to keep it open. Click to show them all (N)';
  el.labels.hidden = !hasLabels();
  el.labels.setAttribute('aria-pressed', String(labels));
  el.labels.title = `Labels on the lines: ${labels ? 'shown. Click to hide them' : 'off. Click to show them'} (L)`;
  const cur = source.current();
  el.fileName.querySelector('.name').textContent = cur?.name ?? 'No file';
  el.fileName.title = `${cur?.src ? `${cur.src} · ` : ''}File: new, open, recent (Ctrl+O opens)`;
  el.fileName.querySelector('.live').hidden = !source.watching();
  document.title = cur ? `${cur.name} · linemap` : 'linemap studio';
  for (const b of [el.download, el.share, el.zoomIn, el.zoomOut, el.zoomFit, el.edit]) b.disabled = !shown;
  document.body.classList.toggle('nomap', !shown);
  updateEditBar();
}

// ---------- edit mode ----------
let toldDirty = false; // the flow shown has edits only in this page, and that was said
function setEditing(on) {
  if (on && !shown) return;
  if (on) { highlight.clearPins(); highlight.leave(); }
  caretKey = null;
  editor.setOn(on);
  // the source is beside the map while editing
  sourcePanel.setOpen(on);
  if (on && innerWidth < 860) setMenu(false);
}
const HINTS = {
  none: 'Drag a box to move it · drag a line to bend it · double-click the map for a new box · click a container to select it · Shift+drag the background to select several · drag the background to pan',
  group: 'Drag it to move all in it · click again for its boxes · F2 or a double-click on its title renames it · drag the + onto a box to connect · Del removes it, its boxes stay',
  nodes: 'Drag one to move them all · click one again to resize them all · Align… lines them up · Shift+click adds or removes a box · Del removes them',
  nodesSize: 'Drag a handle: every box takes that size, each around its centre · click one to move them again · Del removes them',
  node: 'Drag to move · click again to resize · double-click or F2 edits its text · drag the + onto another box to connect them · Del removes the box and its edges',
  size: 'Drag a handle to resize · click again to move · Del removes the box and its edges',
  edge: 'Drag an end onto another box to reattach · click again for the line under the pointer · Lines… picks its lines · Del removes the edge',
  line: 'drag an end onto another box to move only this line · Del takes it off this edge · click again for the whole bundle',
  via: 'Drag to move the bend · double-click or Del removes it',
  adding: 'Click where the new box goes · Esc cancels',
};
function updateEditBar() {
  const on = editor.on();
  el.edit.setAttribute('aria-pressed', String(on));
  el.editBar.hidden = el.editHint.hidden = !on;
  if (!on) return;
  const sel = editor.selection();
  el.editUndo.disabled = !editor.canUndo();
  el.editRedo.disabled = !editor.canRedo();
  el.editDelete.disabled = !sel;
  el.editDeleteAll.hidden = sel?.kind !== 'group';
  el.editLines.hidden = !(sel?.kind === 'edge' || sel?.kind === 'via');
  el.editText.hidden = !editor.textTarget();
  // the container actions, where they apply to the boxes selected
  const acts = editor.containerActions();
  for (const [act, b] of [['group', el.editGroup], ['merge', el.editMerge], ['split', el.editSplit], ['ungroup', el.editUngroup]]) b.hidden = !acts.includes(act);
  el.editAlign.hidden = !editor.arrangeable();
  if (el.editAlign.hidden) closeAlign();
  el.editAdd.setAttribute('aria-pressed', String(editor.adding()));
  const mode = sel?.mode === 'size' ? (sel.kind === 'nodes' ? 'nodesSize' : 'size') : sel?.line ? 'line' : sel?.kind ?? 'none';
  el.editHint.textContent = (mode === 'line' ? `Line ${editor.lineLabel(sel.line)}: ` : sel?.kind === 'nodes' ? `${sel.ids.length} boxes: ` : sel?.kind === 'group' ? `${editor.groupLabel(sel.id)}: ` : '') + HINTS[editor.adding() ? 'adding' : mode];
  // edits that cannot be saved to a file stay in this page: said once per flow, at the first one
  // (a file linemap studio serves is saved at once; a failed save says so itself)
  if (source.dirty() && !toldDirty) {
    toldDirty = true;
    toast('Edits stay in this page: download the DOT file (Download, in the toolbar) to keep them');
  }
}
el.edit.addEventListener('click', () => setEditing(!editor.on()));
el.editAdd.addEventListener('click', () => editor.startAdding());
el.editDelete.addEventListener('click', () => editor.remove());
el.editDeleteAll.addEventListener('click', () => editor.removeDeep());
el.editLines.addEventListener('click', () => editor.editLines());
el.editText.addEventListener('click', () => editor.editText());
el.editPin.addEventListener('click', () => editor.pinAll());
el.editUnpin.addEventListener('click', () => editor.unpinAll());
for (const act of ['group', 'merge', 'split', 'ungroup']) el[`edit${act[0].toUpperCase()}${act.slice(1)}`].addEventListener('click', () => editor.containerAction(act));
// Align / distribute: a menu by its button (the edit bar's, or the one in the selection's toolbar
// on the map); Escape, a click elsewhere, a change of the view or a choice closes it. Arrow keys,
// Home and End move between its items.
let alignFrom = null; // the button it was opened from
function closeAlign({ focus = false } = {}) {
  if (el.alignMenu.hidden) return;
  el.alignMenu.hidden = true;
  el.editAlign.setAttribute('aria-expanded', 'false');
  if (focus && alignFrom === el.editAlign) el.editAlign.focus();
  alignFrom = null;
}
function toggleAlign(anchor) {
  if (!el.alignMenu.hidden) {
    // open from the same button (the toolbar's is drawn anew every time): it closes
    const same = (anchor === el.editAlign) === (alignFrom === el.editAlign);
    closeAlign();
    if (same) return;
  }
  const n = editor.arrangeable();
  if (!n || !anchor) return;
  for (const b of el.alignMenu.querySelectorAll('[data-how$="space"]')) b.disabled = n < 3;
  alignFrom = anchor;
  el.alignMenu.hidden = false;
  el.editAlign.setAttribute('aria-expanded', String(anchor === el.editAlign));
  // below the button, else above it; within the window sideways
  const r = anchor.getBoundingClientRect(), m = el.alignMenu.getBoundingClientRect();
  const top = r.bottom + 6 + m.height <= innerHeight - 4 ? r.bottom + 6 : Math.max(4, r.top - 6 - m.height);
  el.alignMenu.style.left = `${Math.max(4, Math.min(r.left, innerWidth - 4 - m.width))}px`;
  el.alignMenu.style.top = `${top}px`;
  el.alignMenu.querySelector('.item:not(:disabled)')?.focus();
}
el.editAlign.addEventListener('click', () => toggleAlign(el.editAlign));
el.alignMenu.addEventListener('click', (e) => {
  const b = e.target.closest('[data-how]');
  if (!b || b.disabled) return;
  closeAlign({ focus: true });
  editor.align(b.dataset.how);
});
el.alignMenu.addEventListener('keydown', (e) => {
  const items = [...el.alignMenu.querySelectorAll('.item:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: items.length - 1 }[e.key];
  if (to !== undefined) items[(to + items.length) % items.length]?.focus();
  else if (e.key === 'Escape' || e.key === 'Tab') closeAlign({ focus: e.key === 'Escape' });
  else return;
  if (e.key !== 'Tab') e.preventDefault();
  e.stopPropagation(); // Escape keeps the selection
});
// a press elsewhere closes it (its own button toggles it on the click that follows)
document.addEventListener('pointerdown', (e) => {
  if (el.alignMenu.hidden || el.alignMenu.contains(e.target) || e.target.closest?.('#edit-align, [data-act="align"]')) return;
  closeAlign();
}, true);
el.editUndo.addEventListener('click', () => editor.undo());
el.editRedo.addEventListener('click', () => editor.redo());
for (const b of document.querySelectorAll('dialog [data-close]')) b.addEventListener('click', () => b.closest('dialog').close('cancel'));
// edits that are only in this page
window.addEventListener('beforeunload', (e) => { sourcePanel.flush(); if (source.dirty() || sourcePanel.pending()) { e.preventDefault(); e.returnValue = ''; } });

// ---------- source ----------
const source = createSource({
  onText({ text, name, src, flow, fresh, edited }) {
    sourcePanel.setText(text, { fresh, title: name });
    setAddress(linkSrc());
    if (edited) { run({ carry: true }); updateToolbar(); return; }
    editor.forget();
    if (fresh) { toldDirty = false; caretKey = null; }
    if (fresh && loadedOnce) {
      // a different file: its own settings (or the link's), fitted view, nothing pinned
      const link = src || flow != null ? linked : null;
      linked = null;
      pendingView = link?.view ?? null;
      pendingPick = link?.pick ?? null;
      highlight.clearPins();
      freshNext = true;
      // routing: the link's (none: the file's); a file opened by hand keeps the one chosen here
      const { splines, pull, exits } = state.get();
      state.set(fillIn(link?.settings ?? { ...plainSettings(), splines, pull, exits }, state.get())); // runs it
      return;
    }
    loadedOnce = true;
    run({ fresh });
    updateToolbar();
  },
  onError: (title, msg) => { banner(title, msg); if (!shown) setEmpty(true); },
  onWatch: () => updateToolbar(),
  onSave(st, message) {
    if (st === 'error') toast(`Could not save: ${message}`);
    if (st === 'conflict') toast('The file changed on disk, so the last edit was not saved; showing the file as it is now');
    updateEditBar();
  },
  embedded,
});

source.bindDrop(el.drop);
source.bindPaste();
const openFile = () => el.fileInput.click();
el.fileInput.addEventListener('change', () => {
  const f = el.fileInput.files[0];
  if (f) source.loadFile(f);
  el.fileInput.value = '';
});
// New: a small flow to start from, in edit mode (the source beside it, to write the rest)
let editNext = false; // the next map opens in edit mode
const STARTER = `digraph untitled {
  start [label="Start"]
  end   [label="End"]
  subgraph lines {
    subgraph A { label = "Line A"
      start -> end
    }
  }
}
`;
function newFlow() {
  editNext = true;
  source.loadText(STARTER, 'untitled');
}
function toggleFollow() {
  const on = !source.watching();
  source.setWatch(on, { remember: true });
  toast(on ? 'Following saves: the map redraws when the file changes' : 'Not following saves');
}

// the file menu, under the file name: new, open, follow saves, the baked-in flows, recent files
const ago = (t) => {
  const s = (Date.now() - t) / 1000;
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};
function openRecent(r) {
  if (r.src && isHttp()) source.loadUrl(r.src); else source.loadText(r.text, r.name, r.src);
}
function renderRecent() {
  const list = source.recent();
  const flows = source.embedded();
  const cur = source.current();
  const ic = (id) => `<svg class="icon"><use href="#i-${id}"/></svg>`;
  el.recent.innerHTML = `<button class="item" role="menuitem" data-act="new">${ic('new')}<span class="nm">New</span></button>` +
    `<button class="item" role="menuitem" data-act="open">${ic('open')}<span class="nm">Open…</span><kbd>Ctrl+O</kbd></button>` +
    (source.canWatch() ? `<button class="item" role="menuitemcheckbox" aria-checked="${source.watching()}" data-act="follow">${ic('eye')}<span class="nm">Follow saves</span><svg class="icon check"><use href="#i-check"/></svg></button>` : '') +
    '<div class="hint">or paste or drop DOT text anywhere</div><hr>' + (flows.length > 1
    ? `<div class="head">In this file</div>` + flows.map((f, i) => `<button class="item" role="menuitem" data-flow="${i}"${cur && !cur.src && cur.name === f.name && cur.text === f.text ? ' aria-current="true"' : ''}><span class="nm">${esc(f.name)}</span></button>`).join('') + '<hr>'
    : '') + `<div class="head">Recent</div>` + (list.length
    ? list.map((r, i) => `<button class="item" role="menuitem" data-i="${i}"><span class="nm">${esc(r.name)}</span><span class="when">${ago(r.time)}</span></button>`).join('') +
      '<hr><button class="item" data-act="clear"><span class="nm">Clear the list</span></button>'
    : '<div class="empty-note">Files you open show up here.</div>');
}
el.fileName.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!el.recent.hidden) { el.recent.hidden = true; return; }
  closeMenus();
  renderRecent();
  el.recent.hidden = false;
});
el.recent.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  el.recent.hidden = true;
  if (b.dataset.act === 'clear') { source.clearRecent(); renderEmpty(); return; }
  if (b.dataset.act === 'new') { newFlow(); return; }
  if (b.dataset.act === 'open') { openFile(); return; }
  if (b.dataset.act === 'follow') { toggleFollow(); return; }
  if (b.dataset.flow !== undefined) { source.loadEmbedded(Number(b.dataset.flow)); return; }
  const r = source.recent()[Number(b.dataset.i)];
  if (r) openRecent(r);
});
document.addEventListener('click', (e) => { if (!el.recent.hidden && !e.target.closest('.file')) el.recent.hidden = true; });

// the menu button (narrow screens): the toolbar's other controls, in a panel under it
function setMenu(open) {
  el.toolbar.classList.toggle('menu-open', open);
  if (!open) showThemes(false);
  el.menuBtn.setAttribute('aria-expanded', String(open));
}
el.menuBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  el.recent.hidden = true;
  setMenu(!el.toolbar.classList.contains('menu-open'));
});
// an action closes it; through and theme (split buttons) leave it open, to try one after another
el.more.addEventListener('click', (e) => { if (e.target.closest('.btn') && !e.target.closest('.split')) setMenu(false); });
// pointerdown, so a drag on the map closes it too (the stage keeps its pointer events)
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#tb-more, #menu-btn')) setMenu(false); }, true);
matchMedia('(max-width: 860px)').addEventListener('change', () => setMenu(false));

// ---------- empty state ----------
// the repo's examples, listed by the build (build.mjs) from examples/; none without that folder
const EXAMPLES = typeof LINEMAP_EXAMPLES === 'undefined' ? [] : LINEMAP_EXAMPLES;
let examplesChecked = false;
async function renderEmpty() {
  const flows = source.embedded();
  const fl = el.empty.querySelector('.flows');
  fl.hidden = flows.length < 2;
  el.empty.querySelector('p').textContent = flows.length > 1 ? 'Pick a flow from this file, or load your own DOT file.' : 'Load a DOT file to explore it as a transit map.';
  fl.querySelector('.links').innerHTML = flows.map((f, i) => `<button data-flow="${i}">${esc(f.name)}</button>`).join('');
  const recent = source.recent();
  const rl = el.empty.querySelector('.recent-list');
  rl.hidden = !recent.length;
  rl.querySelector('.links').innerHTML = recent.slice(0, 6).map((r, i) => `<button data-i="${i}">${esc(r.name)}</button>`).join('');
  if (!examplesChecked && isHttp() && EXAMPLES.length) {
    examplesChecked = true;
    // served from the repo (pnpm studio)? then offer the examples
    const ok = await fetch(EXAMPLES[0], { method: 'HEAD', cache: 'no-store' }).then((r) => r.ok, () => false);
    const ex = el.empty.querySelector('.examples');
    ex.querySelector('.links').innerHTML = EXAMPLES.map((p) => `<a href="#src=${p}">${p.split('/').pop().replace('.dot', '')}</a>`).join('');
    ex.hidden = !ok;
  }
}
function setEmpty(on) {
  el.empty.hidden = !on;
  if (on) { renderEmpty(); legend.hide(); }
  updateToolbar();
}
el.empty.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.act === 'open') openFile();
  else if (b.dataset.act === 'new') newFlow();
  else if (b.dataset.flow !== undefined) source.loadEmbedded(Number(b.dataset.flow));
  else if (b.dataset.i !== undefined) { const r = source.recent()[Number(b.dataset.i)]; if (r) openRecent(r); }
});

// ---------- banner ----------
function banner(title, msg) {
  el.banner.querySelector('.title').textContent = title;
  el.banner.querySelector('.msg').textContent = msg;
  el.banner.hidden = false;
}
const hideBanner = () => { el.banner.hidden = true; };
el.banner.querySelector('.close').addEventListener('click', hideBanner);

// ---------- search ----------
function zoomToLine(id) {
  const box = highlight.lineBox(id);
  if (box) viewport.zoomTo({ x: box.x - 40, y: box.y - 40, w: box.w + 80, h: box.h + 80 });
}
function select(entry) {
  if (!shown) return;
  if (entry.kind === 'line') {
    if (state.get().hidden.has(entry.id)) {
      pendingPin = entry.id;
      const h = new Set(state.get().hidden);
      h.delete(entry.id);
      state.set({ hidden: h });
      return;
    }
    if (!editor.on()) { highlight.outline([]); highlight.pin([entry.id]); }
    zoomToLine(entry.id);
    return;
  }
  const g = [...el.map.querySelectorAll(entry.kind === 'node' ? 'g.node' : 'g.group')].find((x) => x.id === entry.id);
  if (!g) return;
  let r;
  if (entry.kind === 'node') {
    const n = shown.model.nodes.find((x) => x.id === entry.id);
    r = { x: n.x - n.w / 2, y: n.y - n.h / 2, w: n.w, h: n.h + (n.shape === 'person' ? 30 : 0) };
    // some context around a node: not more than 1.5x
    viewport.zoomTo({ x: r.x - r.w, y: r.y - r.h, w: r.w * 3, h: r.h * 3 }, { maxScale: 1.5 });
  } else {
    const b = g.querySelector('rect').getBBox();
    viewport.zoomTo({ x: b.x - 20, y: b.y - 20, w: b.width + 40, h: b.height + 40 });
  }
  // outlined; in edit mode it is selected (outlined so, its statement marked in the source)
  if (editor.on()) editor.select({ kind: entry.kind === 'container' ? 'group' : 'node', id: entry.id });
  else highlight.outline([entry.id]);
}

// ---------- actions ----------
const baseName = () => (source.current()?.name ?? 'linemap').replace(/\.(dot|gv|txt)$/i, '');
const isBaked = (cur) => cur?.flow !== null && cur?.flow !== undefined;
// the flows a downloaded page has in it: a baked-in flow goes with the others of this page (its
// edits too), any other flow alone
const pageFlows = (cur) => (isBaked(cur) ? source.embedded() : [cur]).map(({ name, text }) => ({ name, text }));
const DOWNLOADS = {
  svg: { icon: 'image', label: 'SVG', ext: '.svg', desc: () => 'The map as shown, with its legend' },
  page: {
    icon: 'page', label: 'Embedded', ext: '.html',
    desc: (cur) => (!pageHtml ? 'Only from a built studio page' : pageFlows(cur).length > 1 ? `This studio in one file, with its ${pageFlows(cur).length} flows` : 'This studio in one file, with the flow in it'),
  },
  dot: { icon: 'code', label: 'DOT', ext: '.dot', desc: () => 'The source of the flow, with your edits' },
};
const downloadAs = {
  svg: () => download(`${baseName()}.svg`, pipeline.exportSvg(shown.model, shown.theme, state.get().labels)),
  page: (cur) => {
    const json = JSON.stringify(pageFlows(cur)).replace(/</g, '\\u003c');
    const here = decodeURIComponent(location.pathname.split('/').pop() || '') || 'linemap.html';
    const name = isBaked(cur) ? (/\.html?$/i.test(here) ? here : `${here}.html`) : `${baseName()}.html`;
    download(name, pageHtml.replace(SLOT, () => SLOT.replace('[]', json)), 'text/html');
    source.markClean();
  },
  dot: (cur) => { download(`${baseName()}.dot`, cur.text, 'text/vnd.graphviz'); source.markClean(); },
};
const downloadSplit = createSplit(document.getElementById('download-split'), {
  attr: 'dl',
  renderMenu: () => Object.entries(DOWNLOADS).map(([k, d]) => `<button class="item" role="menuitem" data-dl="${k}"${k === 'page' && !pageHtml ? ' disabled' : ''}><svg class="icon"><use href="#i-${d.icon}"/></svg><span class="txt"><span class="nm">${d.label}</span><span class="desc">${esc(d.desc(source.current()))}</span></span><kbd>${d.ext}</kbd></button>`).join(''),
  onOpen: () => closeMenus(),
  onPick: (k) => {
    const cur = source.current();
    if (!shown || !cur || (k === 'page' && !pageHtml)) return;
    downloadAs[k](cur);
    setMenu(false);
    updateEditBar();
  },
});
// Share: a link to the file with what is ticked in its menu, as it is here; the rest is then as the
// reader has it, or as in the file. This is the link with all of it. The view only once zoomed or
// panned: a map that is fitted is fitted to the reader's window too. In edit mode what is selected
// counts as picked.
function linkHere() {
  const s = state.get(), src = linkSrc();
  if (!shown || !src) return null;
  const sel = editor.selection();
  const pick = !editor.on() ? highlight.picked()
    : { lines: sel?.line ? [sel.line] : [], nodes: picked().filter((t) => t.kind !== 'edge').map((t) => t.id) };
  const settings = { ...s, theme: effectiveTheme(), notes: hasNotes() ? s.notes : null, labels: hasLabels() ? s.labels : null };
  return { src, settings, pick, view: viewport.isFitted() ? null : viewport.getView() };
}
async function share() {
  if (!shown) return;
  const link = linkHere();
  if (!link) { toast('No link can open this map: only this page has it. Download it instead'); return; }
  const leftOut = LINK_PARTS.filter((part) => !inLink(part));
  if (!(await copyText(location.href.split('#')[0] + hashOf(trimLink(link, leftOut))))) toast('The browser did not let the page copy the link');
  else toast(source.dirty() ? 'Link copied, but without your edits: only this page has them' : leftOut.length ? 'Link copied' : 'Link copied: it opens the map as you see it');
}
// The parts a link can have, as the menu lists them, with what each is now. `on`: ticked by default,
// which is what is picked or hidden, not how the map looks. What is ticked otherwise is remembered
// for the next visit ({ part: ticked }), until the × beside the menu's title goes back to the default.
const count = (n) => n || 'none';
const SHARE = {
  lines: { label: 'Selected lines', on: true, now: (l) => count(l.pick.lines.length) },
  nodes: { label: 'Selected boxes and notes', on: true, now: (l) => count(l.pick.nodes.length) },
  hide: { label: 'Hidden lines', on: true, now: (l) => count(l.settings.hidden.size) },
  view: { label: 'Zoom and position', now: () => (viewport.isFitted() ? 'whole map' : 'as shown') },
  through: { label: 'Lines through nodes', now: (l) => THROUGH[l.settings.mode].label.toLowerCase() },
  routing: { label: 'Line routing', now: () => (ownRouting() ? ROUTING[currentPreset()] ?? CUSTOM : { label: 'as in file' }).label },
  theme: { label: 'Theme', now: (l) => THEMES[l.settings.theme].label },
  notes: { label: 'Notes on or off', now: (l) => (l.settings.notes ? 'on' : 'off'), has: () => hasNotes() },
  labels: { label: 'Labels on or off', now: (l) => (l.settings.labels ? 'on' : 'off'), has: () => hasLabels() },
};
const SHARE_KEY = 'linemap:share';
const byDefault = (part) => !!SHARE[part].on;
let ticked = Object.fromEntries(Object.entries(store.get(SHARE_KEY) ?? {})
  .filter(([part, on]) => LINK_PARTS.includes(part) && on === !byDefault(part)));
const inLink = (part) => ticked[part] ?? byDefault(part);
const shareSplit = createSplit(document.getElementById('share-split'), {
  onMain: () => { setMenu(false); share(); },
  renderMenu: () => {
    const link = linkHere();
    if (!link) return '<div class="hint">No link can open this map: only this page has it.</div>';
    return `<div class="head">The link has<button type="button" class="reset" title="Back to the default" aria-label="Back to the default"${Object.keys(ticked).length ? '' : ' disabled'}><svg class="icon small"><use href="#i-close"/></svg></button></div>${Object.entries(SHARE).filter(([, p]) => p.has?.() ?? true).map(([part, p]) => `<label class="item"><input type="checkbox" value="${part}"${inLink(part) ? ' checked' : ''}><span class="nm">${p.label}</span><span class="when">${esc(String(p.now(link)))}</span></label>`).join('')}`;
  },
  onOpen: () => closeMenus(),
});
const shareMenu = document.getElementById('share-menu');
function setTicked(next) {
  ticked = next;
  store.set(SHARE_KEY, ticked);
  for (const box of shareMenu.querySelectorAll('input')) box.checked = inLink(box.value);
  shareMenu.querySelector('.reset').disabled = !Object.keys(ticked).length;
}
shareMenu.addEventListener('change', (e) => {
  const { [e.target.value]: _, ...rest } = ticked;
  setTicked(e.target.checked === byDefault(e.target.value) ? rest : { ...rest, [e.target.value]: e.target.checked });
});
shareMenu.addEventListener('click', (e) => {
  if (!e.target.closest('.reset')) return;
  setTicked({});
  shareMenu.querySelector('input').focus(); // (the button is disabled now)
});
const openHelp = () => { if (!el.help.open) el.help.showModal(); };
el.helpBtn.addEventListener('click', openHelp);
document.getElementById('brand').addEventListener('click', openHelp);
el.zoomIn.addEventListener('click', () => viewport.zoomIn());
el.zoomOut.addEventListener('click', () => viewport.zoomOut());
el.zoomFit.addEventListener('click', () => viewport.fit());

// ---------- keys ----------
window.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  const typing = e.target.closest?.('input:not([type="checkbox"]), textarea, [contenteditable]');
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && shown) { e.preventDefault(); search.focus(); return; }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') { e.preventDefault(); openFile(); return; }
  if (editor.on() && !typing) {
    const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
    const act = mod && k === 'z' ? (e.shiftKey ? editor.redo : editor.undo) : mod && k === 'y' ? editor.redo
      : !mod && !e.altKey && (e.key === 'Delete' || e.key === 'Backspace') ? editor.remove
        : !mod && !e.altKey && k === 'p' && editor.togglePin() ? () => {}
          : !mod && !e.altKey && k === 'l' && (editor.selection()?.kind === 'edge' || editor.selection()?.kind === 'via') ? editor.editLines
            // F2, or Enter (not on a button, link or menu, where it means a click): the text of the box,
            // note or container selected
            : !mod && !e.altKey && !e.shiftKey && (e.key === 'F2' || (e.key === 'Enter' && !e.target.closest?.('button, a[href], select, summary, [role="button"], [role="menuitem"], [role="option"]'))) && editor.textTarget() ? editor.editText
        : e.key === 'Escape' && editor.escape() ? () => {} : null;
    if (act) { e.preventDefault(); act(); return; }
  }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  const pan = e.shiftKey ? 400 : 120;
  const keys = {
    '/': () => search.focus(),
    '?': openHelp,
    '+': () => viewport.zoomIn(), '=': () => viewport.zoomIn(),
    '-': () => viewport.zoomOut(), _: () => viewport.zoomOut(),
    0: () => viewport.fit(),
    ArrowLeft: () => viewport.panBy(-pan, 0), ArrowRight: () => viewport.panBy(pan, 0),
    ArrowUp: () => viewport.panBy(0, -pan), ArrowDown: () => viewport.panBy(0, pan),
    r: () => source.reload(),
    e: () => setEditing(!editor.on()),
    n: () => { if (hasNotes()) toggleNotes(); },
    l: () => { if (hasLabels()) toggleLabels(); },
    o: cyclePreset,
    s: share, S: share,
    // the next theme, fancy or not as now
    t: () => {
      const cur = effectiveTheme(), next = BASES[(BASES.indexOf(baseOf(cur)) + 1) % BASES.length];
      setTheme(isFancy(cur) && THEMES[next + FANCY] ? next + FANCY : next);
    },
    Escape: () => { closeMenus(); setMenu(false); highlight.clearPins(); highlight.foldNotes(); hideBanner(); },
  };
  const fn = keys[e.key];
  if (!fn || (!shown && !['/', '?', 'Escape'].includes(e.key))) return;
  e.preventDefault();
  fn();
});

// a hash typed or pasted into the address bar, or a #src= link clicked
window.addEventListener('hashchange', async () => {
  const link = readHash();
  const cur = source.current();
  if (link.src && link.src !== (cur?.flow != null ? cur.name : cur?.src)) {
    linked = link;
    if (await openSrc(link.src)) return;
    linked = null;
    if (cur) setAddress(linkSrc()); // the file still shown
    return;
  }
  // the file shown (or no file named): the link's settings, view and picks on it
  if (editor.on()) setEditing(false);
  pendingPick = link.pick;
  if (!shown) pendingView = link.view;
  else if (link.view) viewport.setView(link.view);
  else viewport.fit();
  state.set(fillIn(link.settings, state.get()));
  if (cur) setAddress(linkSrc());
});

// ---------- start ----------
updateToolbar();
// A #src= link opens that file, also in a page with flows baked in; one that names a baked-in
// flow opens that flow (picking one puts its name there). If it cannot be loaded, the baked-in
// flows are there as without it. The query is not read: hosts such as Notion's file preview put
// their own ?src= there. One baked-in flow opens right away; several are offered on the start
// screen.
function openEmbedded() {
  if (embedded.length === 1) source.loadEmbedded(0); else setEmpty(true);
}
if (initial.src) {
  openSrc(initial.src).then((ok) => {
    if (ok || !embedded.length) return;
    keepBanner = embedded.length === 1; // the baked-in flow is drawn under the error, which stays
    openEmbedded();
  });
} else if (embedded.length) {
  openEmbedded();
} else {
  const last = source.last();
  if (last?.text) { source.loadText(last.text, last.name, last.src); source.restoreWatch(); } else setEmpty(true);
}

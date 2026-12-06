// Turns a flow (DOT text) into the in-memory model used by every later stage. No I/O here:
// the caller reads the file, so the same code runs in the browser.
import { readDot } from './dot.mjs';
import { RICH_LABEL, isStyled } from './rich.mjs';
import { autoColor, THEMES } from './theme.mjs';

export const STYLE = {
  font: 15,
  lineHeight: 19,
  notePad: 12,
  groupPad: 60,
  lineWidth: 9,
  linePitch: 9, // distance between line centres inside a bundle; equal to lineWidth = no gap
  markerSpacing: 240, // distance between direction triangles along a line
};

// Every box is a node; its size and type come from its shape and its DOT attributes. Precedence,
// lowest first: BASE, the shape's defaults, the attributes (including `node [...]` defaults).
// Colours come from the theme (theme.mjs) unless the DOT file sets them.
const BASE = { 'font-size': 15 };
// `size`: the size of a node with lines through it (`through=true`) or a person; other nodes fit
// their label (`fit`), notes their text.
const SHAPES = {
  box: { size: [250, 170] },
  diamond: { size: [300, 200] },
  person: { size: [140, 140], bold: true },
  cylinder: { size: [250, 170] },
  queue: { size: [250, 170] },
  // A note is sized from its text and left-aligned.
  note: { 'font-size': 13, italic: true },
};
// A node with no width or height fits its label: the text plus a margin, at least MIN_SIZE (and
// wide enough for the widest bundle at it, see parseFlow), rounded up to whole SIZE_STEPs so
// boxes of similar labels come out alike and their sides stay on the grid.
const MIN_SIZE = { box: [120, 60], queue: [130, 60], cylinder: [120, 80], diamond: [160, 80] };
const SIZE_STEP = 20;
const LANE_MARGIN = 16; // a bundle keeps this far from a node's corners
const step = (v) => Math.ceil(v / SIZE_STEP) * SIZE_STEP;
// `badges`: how many badges it may carry in its top right corner (a link, a hidden note's; see
// badges.mjs), which then keep clear of the text: beside it, or above it in a diamond.
const BADGE_ROOM = 29; // a badge and the gap before it (badges.mjs: BADGE + INSET)
function fit(shape, label, style, badges = 0) {
  const rows = label.split('\n');
  const tw = Math.max(...rows.map((r) => textWidth(r, style.fontSize))) * (style.bold ? BOLD_WIDER : 1);
  const th = rows.length * style.lineHeight;
  const [mw, mh] = MIN_SIZE[shape];
  const [w, h] = shape === 'diamond' ? [2 * tw + 40, 2 * th + 30] // the text's corners inside the diamond
    : shape === 'queue' ? [tw + 48 + 32, th + 40] // its rounded ends
      : shape === 'cylinder' ? [tw + 48, th + 40 + 28] // its top
        : [tw + 48, th + 40];
  const room = !badges ? [0, 0] : shape === 'diamond' ? [badges > 1 ? 2 * tw + 40 + 4 * BADGE_ROOM : 0, 2 * th + 60]
    : [tw + 12 + 2 * badges * BADGE_ROOM + (shape === 'queue' ? 32 : 0), 0];
  return { w: step(Math.max(mw, w, room[0])), h: step(Math.max(mh, h, room[1])) };
}
const SHAPE_ALIASES = { rect: 'box', rectangle: 'box' };
// Shapes whose inside is a plain rectangle, so lines can be drawn through them (`through=true`).
const THROUGH_SHAPES = ['box', 'queue', 'cylinder'];
export const canThrough = (node) => node.kind === 'node' && THROUGH_SHAPES.includes(node.shape);
// A cluster subgraph is a container; its box is computed from its members.
// Its `color` is an accent: the theme derives a tinted fill, border and title from it.
const CONTAINER = { 'font-size': 18, bold: true };

// Style attributes, with Graphviz's names and units (fontsize in points = px).
const STYLE_ATTRS = ['color', 'fillcolor', 'fontcolor', 'fontsize'];
const DOT_ATTRS = {
  graph: ['label', 'theme', 'legend', 'legendpos'],
  cluster: ['label', 'class', ...STYLE_ATTRS],
  line: ['label', 'color'],
  node: ['label', 'class', 'shape', 'pos', 'width', 'height', 'through', 'URL', 'href', ...STYLE_ATTRS],
  edge: ['label', 'lines', 'via'],
};
// Attributes that only Graphviz uses. They are accepted, so the file still previews well in
// Graphviz tools, and otherwise ignored.
const GRAPHVIZ_ONLY = new Set(['style', 'arrowhead', 'arrowtail', 'arrowsize', 'dir', 'rankdir', 'splines',
  'penwidth', 'fontname', 'margin', 'ranksep', 'nodesep', 'compound', 'constraint', 'weight', 'labeljust',
  'labelloc', 'tooltip', 'bgcolor', 'newrank', 'concentrate', 'fixedsize']);

const check = (kind, id, attrs) => {
  for (const k of Object.keys(attrs)) {
    if (!DOT_ATTRS[kind].includes(k) && !GRAPHVIZ_ONLY.has(k)) throw new Error(`${kind} ${id}: unknown attribute "${k}"`);
  }
};
const px = (v, what) => {
  const m = /^(-?\d+(?:\.\d+)?)(px)?$/.exec(v);
  if (!m) throw new Error(`${what}: expected a number of px, got "${v}"`);
  return Number(m[1]);
};
// Sizes are in inches, as in Graphviz, so a Graphviz preview gets them right. 1 in = 72 px.
const inches = (v, what) => {
  const m = /^\d+(?:\.\d+)?$/.exec(v);
  if (!m || !(Number(v) > 0)) throw new Error(`${what}: expected a number of inches above zero, got "${v}"`);
  return Math.round(Number(v) * 72);
};
// "x,y" (Graphviz's "x,y!" is accepted too), in px, y pointing down, as a point {x, y}.
const point = (v, what) => {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*!?\s*$/.exec(v);
  if (!m) throw new Error(`${what}: expected "x,y", got "${v}"`);
  return { x: Number(m[1]), y: Number(m[2]) };
};
// Colours are hex only (#rgb or #rrggbb), returned as lower-case #rrggbb. Hex is valid Graphviz
// too, and a fixed form means no DOT value ever reaches the SVG as anything but six hex digits.
const color = (v, what) => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
  if (!m) throw new Error(`${what}: expected a colour like #1565c0, got "${v}"`);
  return `#${(m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]).toLowerCase()}`;
};
// Links: http(s), mailto or relative (no scheme), so a URL can never run script.
const url = (v, what) => {
  if (/^(https?:|mailto:)/i.test(v) || !/^[^/?#]*:/.test(v)) return v;
  throw new Error(`${what}: URL must be http(s), mailto or relative, got "${v}"`);
};

// DOT style attributes -> the property names the rest of the pipeline uses.
function styleProps(attrs, what) {
  const p = {};
  if (attrs.color !== undefined) p.stroke = color(attrs.color, `${what}: color`);
  if (attrs.fillcolor !== undefined) p.fill = color(attrs.fillcolor, `${what}: fillcolor`);
  if (attrs.fontcolor !== undefined) p['font-color'] = color(attrs.fontcolor, `${what}: fontcolor`);
  if (attrs.fontsize !== undefined) p['font-size'] = px(attrs.fontsize, `${what}: fontsize`);
  if (attrs.width !== undefined) p.width = inches(attrs.width, `${what}: width`);
  if (attrs.height !== undefined) p.height = inches(attrs.height, `${what}: height`);
  return p;
}

// Rough text width; good enough for sizing notes without a font engine.
export const textWidth = (s, size) => s.length * size * 0.56;
const BOLD_WIDER = 1.08; // bold text runs this much wider

// Size of an edge label's pill.
export const edgeLabelSize = (label) => {
  const rows = label.split('\n');
  return { w: Math.max(...rows.map((r) => textWidth(r, 12))) + 18, h: rows.length * 15 + 8 };
};

// Where the legend goes: outside the map on one side (`legend`), or at a point (`legendpos`).
// `bottom-left` is below the map, at its left end; `left-bottom` left of it, at its lower end.
export const LEGEND_ANCHORS = ['bottom-left', 'bottom', 'bottom-right', 'top-left', 'top', 'top-right',
  'left-top', 'left', 'left-bottom', 'right-top', 'right', 'right-bottom'];
// A legend at a point is an obstacle like a pinned node (placement and routing keep clear of it,
// see `obstacles`), under this id, which no DOT file can use.
export const LEGEND_ID = '(legend)';
// The legend's size, from its lines (hidden lines stay in it, greyed). render draws it with the
// same row height and padding.
export const LEGEND_ROW = 28, LEGEND_PAD = 18;
export function legendSize(lines) {
  return {
    w: 96 + Math.max(...lines.map((l) => textWidth(l.label, 14))) + LEGEND_PAD,
    h: lines.length * LEGEND_ROW + 2 * LEGEND_PAD + 22,
  };
}

// fill, stroke and fontColor: only when the DOT file sets them, otherwise the theme's.
const pickStyle = (p) => ({
  fill: p.fill, stroke: p.stroke, fontColor: p['font-color'],
  fontSize: p['font-size'], lineHeight: Math.round(p['font-size'] * 1.27),
  italic: !!p.italic, bold: !!p.bold,
});

export function parseFlow(text) {
  const dot = readDot(text);
  check('graph', dot.id, dot.attrs);
  const theme = dot.attrs.theme ?? null;
  if (theme && !THEMES[theme]) throw new Error(`graph: unknown theme "${theme}" (known: ${Object.keys(THEMES).join(', ')})`);
  const anchor = dot.attrs.legend ?? 'bottom-left';
  if (!LEGEND_ANCHORS.includes(anchor)) throw new Error(`graph: unknown legend "${anchor}" (known: ${LEGEND_ANCHORS.join(', ')})`);
  const legendAt = dot.attrs.legendpos !== undefined ? point(dot.attrs.legendpos, 'graph: legendpos') : null;

  const lines = dot.lines.map((l, index) => {
    check('line', l.id, l.attrs);
    // no colour: the next one from the palette
    // (`auto`: its palette number, for render to paint it in the theme's palette)
    if (l.attrs.color === undefined) return { id: l.id, index, label: l.attrs.label ?? l.id, color: autoColor(index), auto: index };
    return { id: l.id, index, label: l.attrs.label ?? l.id, color: color(l.attrs.color, `line ${l.id}: color`) };
  });
  const lineById = new Map(lines.map((l) => [l.id, l]));

  const groups = dot.clusters.map((c) => {
    check('cluster', c.id, c.attrs);
    const { stroke: accent, ...own } = styleProps(c.attrs, `cluster ${c.id}`);
    return {
      id: c.id,
      // no label: the id less its cluster prefix; an empty or blank one: no title at all
      label: c.attrs.label === undefined ? c.id.replace(/^cluster_?/, '') : c.attrs.label.trim() ? c.attrs.label : '',
      accent: accent ?? null,
      parent: c.parent?.id ?? null,
      classes: c.attrs.class ?? '',
      style: pickStyle({ ...CONTAINER, ...own }),
    };
  });

  const nodes = [];
  const notes = [];
  for (const n of dot.nodes) {
    check('node', n.id, n.attrs);
    const shape = SHAPE_ALIASES[n.attrs.shape] ?? n.attrs.shape ?? 'box';
    if (!SHAPES[shape]) throw new Error(`node ${n.id}: unknown shape "${shape}" (known: ${Object.keys(SHAPES).join(', ')})`);
    const own = styleProps(n.attrs, `node ${n.id}`);
    const style = pickStyle({ ...BASE, ...SHAPES[shape], ...own });
    const at = n.attrs.pos !== undefined ? point(n.attrs.pos, `node ${n.id}: pos`) : null;
    const through = n.attrs.through === undefined ? false : n.attrs.through === 'true' ? true
      : n.attrs.through === 'false' ? false : null;
    if (through === null) throw new Error(`node ${n.id}: through must be true or false, got "${n.attrs.through}"`);
    if (through && !THROUGH_SHAPES.includes(shape)) {
      throw new Error(`node ${n.id}: through=true needs one of the shapes ${THROUGH_SHAPES.join(', ')}, not ${shape}`);
    }
    const link = n.attrs.href ?? n.attrs.URL; // synonyms in Graphviz; href wins
    const item = {
      id: n.id, shape, label: n.attrs.label ?? n.id, style,
      classes: n.attrs.class ?? '',
      url: link !== undefined ? url(link, `node ${n.id}`) : null,
      group: n.cluster?.id ?? null,
      pinned: !!at,
      through,
      x: at?.x, y: at?.y, // centre
    };
    if (shape === 'note') {
      // an HTML-like label with styles (rich.mjs): runs of styled text, else plain rows
      const rich = n.attrs[RICH_LABEL];
      item.rich = rich && rich.text === n.attrs.label && isStyled(rich.rows) ? rich.rows : null;
      const rows = item.rich ? item.rich.map((r) => r.reduce((w, t) => w + textWidth(t.text, style.fontSize) * (t.b ? BOLD_WIDER : 1), 0))
        : item.label.split('\n').map((r) => textWidth(r, style.fontSize));
      const pad = STYLE.notePad;
      item.kind = 'note';
      item.attach = null;
      item.w = own.width ?? Math.ceil(Math.max(...rows)) + 2 * pad;
      item.h = own.height ?? rows.length * style.lineHeight + 2 * pad;
      notes.push(item);
    } else {
      item.kind = 'node';
      const fixed = shape === 'person' || through;
      const size = (badges) => {
        const auto = fixed ? { w: SHAPES[shape].size[0], h: SHAPES[shape].size[1] } : fit(shape, item.label, style, badges);
        item.w = own.width ?? auto.w;
        item.h = own.height ?? auto.h;
      };
      size(item.url ? 1 : 0);
      item.fits = { w: own.width === undefined && !fixed, h: own.height === undefined && !fixed, size };
      nodes.push(item);
    }
    // its own statements set its size (not `node [...]` defaults): the studio can take it away
    item.sized = n.own.has('width') || n.own.has('height');
  }
  if (!nodes.length && !notes.length) throw new Error('the graph has no nodes');
  // every node and note by id (the legend is not one: it is `legend`, and `obstacles` adds it)
  const items = new Map([...nodes, ...notes].map((n) => [n.id, n]));
  if (legendAt && items.has(LEGEND_ID)) throw new Error(`node ${LEGEND_ID}: this id is taken by the legend`);
  const legend = { anchor, at: legendAt, ...legendSize(lines) };
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const inGroup = (item, gid) => {
    for (let g = item.group; g; g = groupById.get(g).parent) if (g === gid) return true;
    return false;
  };

  // An edge end may also be a cluster id: the edge then ends at the container's border.
  // An edge to or from a note attaches the note. Every other edge carries the lines listed in its
  // `lines` attribute. The same pair of nodes may appear in several edge statements: their lines
  // are merged into one edge, and their labels must agree. Edge order = first appearance.
  const edgeById = new Map();
  const firstLine = new Map(); // edge id -> DOT line of its first statement, for errors
  for (const x of dot.edges) {
    const id = `${x.from}->${x.to}`;
    check('edge', id, x.attrs);
    const [a, b] = [items.get(x.from) ?? groupById.get(x.from), items.get(x.to) ?? groupById.get(x.to)];
    if (x.from === x.to) throw new Error(`DOT line ${x.line}: edge ${id} is a loop`);
    for (const [g, other] of [[a, b], [b, a]]) {
      if (groupById.has(g.id) && (inGroup(other, g.id) || (groupById.has(other.id) && inGroup({ group: other.parent }, g.id)))) {
        throw new Error(`DOT line ${x.line}: edge ${id} links container ${g.id} to something inside it`);
      }
    }
    if (a.kind === 'note' || b.kind === 'note') {
      if (groupById.has(a.id) || groupById.has(b.id)) throw new Error(`DOT line ${x.line}: edge ${id}: a note attaches to a node, not a container`);
      if (a.kind === b.kind) throw new Error(`DOT line ${x.line}: edge ${id} links two notes`);
      if (x.attrs.lines) throw new Error(`DOT line ${x.line}: edge ${id} attaches a note, so it cannot carry lines`);
      const [note, target] = a.kind === 'note' ? [a, b] : [b, a];
      if (note.attach && note.attach !== target.id) throw new Error(`note ${note.id}: attached to both ${note.attach} and ${target.id}`);
      note.attach = target.id;
      continue;
    }
    // a statement may leave the lines to another one of the same edge (e.g. one that only sets `via`)
    const lineIds = (x.attrs.lines ?? '').split(/[\s,]+/).filter(Boolean);
    if (!edgeById.has(id)) {
      edgeById.set(id, { id, from: x.from, to: x.to, lines: [], label: null, via: [] });
      firstLine.set(id, x.line);
    }
    const e = edgeById.get(id);
    for (const lid of lineIds) {
      const l = lineById.get(lid);
      if (!l) throw new Error(`DOT line ${x.line}: edge ${id}: unknown line "${lid}"`);
      if (!e.lines.includes(l)) e.lines.push(l);
    }
    const label = x.attrs.label;
    if (label) {
      if (e.label && e.label !== label) throw new Error(`edge ${id}: label "${label}" conflicts with "${e.label}"`);
      e.label = label;
    }
    if (x.attrs.via) e.via = x.attrs.via.trim().split(/\s+/).map((p) => point(p, `edge ${id}: via`));
  }
  for (const e of edgeById.values()) {
    if (!e.lines.length) throw new Error(`DOT line ${firstLine.get(e.id)}: edge ${e.id} has no lines; set lines="..." on it or with edge [lines="..."]`);
  }
  // Lane order inside a bundle follows the order of the line declarations.
  for (const e of edgeById.values()) e.lines.sort((a, b) => a.index - b.index);
  const edges = [...edgeById.values()];
  // a node that fits its label leaves room for the badge of a note attached to it too
  for (const note of notes) {
    const n = note.attach && items.get(note.attach);
    if (n?.kind === 'node' && !n.fits.noted) { n.fits.noted = true; n.fits.size((n.url ? 1 : 0) + 1); }
  }
  // and it is wide and high enough for the widest bundle at it
  for (const e of edges) {
    const need = step(e.lines.length * STYLE.linePitch + 2 * LANE_MARGIN);
    for (const n of [items.get(e.from), items.get(e.to)]) {
      if (n?.kind !== 'node') continue;
      if (n.fits.w) n.w = Math.max(n.w, need);
      if (n.fits.h) n.h = Math.max(n.h, need);
    }
  }
  for (const n of nodes) delete n.fits;

  return { theme, lines, groups, groupById, nodes, notes, items, edges, legend };
}

// What placement and routing keep clear of: every node and note, and a legend at a point, as a
// pinned box with no lines and no container (nothing is drawn for it but the legend). The legend
// has a point only when there are lines to list; layout's `legend: false` takes it away.
export function obstacles(model) {
  const { at, w, h } = model.legend;
  const out = [...model.items.values()];
  if (at && model.lines.length) out.push({ id: LEGEND_ID, kind: 'legend', shape: 'box', group: null, pinned: true, x: at.x, y: at.y, w, h });
  return out;
}

// The containers an item is in, innermost first.
export function containersOf(model, item) {
  const out = new Set();
  for (let g = item?.group; g; g = model.groupById.get(g).parent) out.add(g);
  return out;
}

export const rectOf = (n, pad = 0) => ({
  x0: n.x - n.w / 2 - pad, y0: n.y - n.h / 2 - pad,
  x1: n.x + n.w / 2 + pad, y1: n.y + n.h / 2 + pad,
});

// Container rectangles are derived from their members (and nested containers), so they never
// need positions.
export function groupRects(model) {
  const out = new Map();
  const rectFor = (g) => {
    if (out.has(g.id)) return out.get(g.id);
    const rs = [...model.nodes, ...model.notes]
      .filter((n) => n.group === g.id && n.x !== undefined)
      .map((n) => rectOf(n, STYLE.groupPad));
    for (const c of model.groups.filter((c) => c.parent === g.id)) {
      const r = rectFor(c);
      if (r) rs.push(rectOf({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2, w: r.x1 - r.x0, h: r.y1 - r.y0 }, STYLE.groupPad / 2));
    }
    const r = rs.length ? {
      x0: Math.min(...rs.map((q) => q.x0)), y0: Math.min(...rs.map((q) => q.y0)),
      x1: Math.max(...rs.map((q) => q.x1)), y1: Math.max(...rs.map((q) => q.y1)),
    } : null;
    out.set(g.id, r);
    return r;
  };
  for (const g of model.groups) rectFor(g);
  for (const [id, r] of out) if (!r) out.delete(id);
  return out;
}

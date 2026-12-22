// A layered layout (after Sugiyama) of the whole flow, top to bottom, for boxes without a `pos`
// (place.mjs): boxes in layers, edges running down from one to the next, in an order that keeps
// crossings few and at places that keep edges straight.
//
// Every container is laid out by itself, the innermost first, and is then one box in the layout
// of its parent; so nothing overlaps, and members stay together. An edge between boxes of
// different containers counts where the two part: it joins the two containers (or a container and
// a box) that lie side by side in the innermost container that holds both. What it means for the
// inside of each is a hint: the member it leaves from goes towards the bottom, the one it enters
// towards the top, and both towards the side the other end is on. That is only known
// once all is placed, so all of it is done again with the hints of the time before (PASSES).
//
// One level (a container, or the whole map) goes through these steps, each connected part of it
// on its own; the parts are then set side by side, in rows:
//   loops      an edge that leads back is turned round: one to a box that led to it, in a walk
//              along the edges that starts at the boxes in the file's order, so that what the
//              file begins with is on top;
//   layers     each box as high as its edges let it, then moved to where they are shortest;
//   chains     an edge over more than one layer gets a bend on each layer between, which
//              keeps a lane free for it;
//   order      in each layer by the mean place of the neighbours above, then below, and
//              so on, and by swapping neighbours; the order with the fewest crossings wins;
//   places     each box as near the mean of its neighbours as the order and the gaps allow.
// Nothing here is random, and ties keep the file's order, so a map is always placed the same way.

const PASSES = 3;
const SWEEPS = 12;       // of the order, down and up
const SETTLE = 40;       // of the places
const LANE = 48;         // room beside the lane of an edge that passes a layer
const CHAIN = 3;         // how much straighter than others an edge over several layers is kept
const HINT = 0.5;        // what a hint counts, against an edge
const ASPECT = 1.6;      // width by height the parts of a level are set out to
const ROW = 4;           // the same for a container with edges to the outside, which run up and down

//   items    [{ id, w, h, group }]
//   groups   [{ id, parent }]
//   links    [{ from, to, lines }], item or container ids; `lines`: how many run there
//   pad      { item, group }: room between a container's border and an item, or a container, in it
//   gap      { item, group }: between two boxes side by side or one above the other, and
//            between a container and what is beside it
//   pitch    width of a line
// Returns Map id -> {x, y}, the centres of the items.
export function layeredLayout({ items, groups, links, pad, gap, pitch }) {
  const parentOf = new Map([...items.map((n) => [n.id, n.group ?? null]), ...groups.map((g) => [g.id, g.parent ?? null])]);
  const isGroup = new Set(groups.map((g) => g.id));
  // members of each level, in the order of the file (a container comes with its first item)
  const place = new Map(items.map((n, k) => [n.id, k]));
  for (const n of items) for (let g = n.group; g; g = parentOf.get(g)) if (!place.has(g)) place.set(g, place.get(n.id) - 0.5);
  const kids = new Map();
  for (const id of [...items, ...groups].map((n) => n.id).filter((id) => place.has(id)).sort((a, b) => place.get(a) - place.get(b))) {
    const p = parentOf.get(id);
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(id);
  }
  // each link where its ends part, and the hints it gives inside the containers it leaves and enters
  const inner = new Map(); // level -> [{ a, b, from, to, w }]
  const hints = new Map(); // level -> [{ id: member, end, other: id, out }]
  const add = (map, key, value) => { if (!map.has(key)) map.set(key, []); map.get(key).push(value); };
  const chain = (id) => { const out = []; for (let k = id; k !== null; k = parentOf.get(k)) out.push(k); return [...out, null]; };
  for (const { from, to, lines = 1 } of links) {
    if (!place.has(from) || !place.has(to)) continue; // (an empty container)
    const [ca, cb] = [chain(from), chain(to)];
    if (ca.includes(to) || cb.includes(from)) continue;
    const level = ca.find((k) => cb.includes(k));
    const [i, j] = [ca.indexOf(level), cb.indexOf(level)];
    add(inner, level, { a: ca[i - 1], b: cb[j - 1], from, to, w: 1 + (lines - 1) / 4, lines });
    for (let k = 1; k < i; k++) add(hints, ca[k], { id: ca[k - 1], end: from, other: to, out: true });
    for (let k = 1; k < j; k++) add(hints, cb[k], { id: cb[k - 1], end: to, other: from, out: false });
  }

  const size = new Map(items.map((n) => [n.id, { w: n.w, h: n.h }]));
  const rel = new Map(); // id -> its centre, from that of its container
  let at = null;         // the same from the origin, as the pass before had it
  const offset = (id, child) => { // how far right of the middle of `child` its member `id` is
    let x = 0;
    for (let k = id; k !== child; k = parentOf.get(k)) x += rel.get(k)?.x ?? 0;
    return x;
  };
  const gapOf = (a, b) => (isGroup.has(a) || isGroup.has(b) ? gap.group : gap.item);

  const level = (id) => {
    const members = kids.get(id);
    for (const k of members) if (isGroup.has(k)) level(k);
    const centre = at?.get(id)?.x ?? 0;
    const outside = (hints.get(id) ?? []).map((h) => ({ ...h, x: at ? at.get(h.other).x - centre : null }));
    const spots = arrange(members, {
      size, gapOf, pitch, gap: gap.item,
      edges: (inner.get(id) ?? []).map((e) => ({ ...e, da: offset(e.from, e.a), db: offset(e.to, e.b) })),
      hints: outside.map((h) => ({ ...h, d: offset(h.end, h.id) })),
    });
    // the container's border, round its members, and their places from its middle
    const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const [k, p] of spots) {
      const { w, h } = size.get(k), m = id === null ? 0 : isGroup.has(k) ? pad.group : pad.item;
      box.x0 = Math.min(box.x0, p.x - w / 2 - m); box.x1 = Math.max(box.x1, p.x + w / 2 + m);
      box.y0 = Math.min(box.y0, p.y - h / 2 - m); box.y1 = Math.max(box.y1, p.y + h / 2 + m);
    }
    size.set(id, { w: box.x1 - box.x0, h: box.y1 - box.y0 });
    for (const [k, p] of spots) rel.set(k, { x: p.x - (box.x0 + box.x1) / 2, y: p.y - (box.y0 + box.y1) / 2 });
  };
  if (!kids.size) return new Map();
  for (let pass = 0; pass < (hints.size ? PASSES : 1); pass++) {
    level(null);
    const now = new Map([[null, { x: 0, y: 0 }]]);
    const settle = (id) => {
      for (const k of kids.get(id) ?? []) {
        const p = now.get(id), r = rel.get(k);
        now.set(k, { x: p.x + r.x, y: p.y + r.y });
        settle(k);
      }
    };
    settle(null);
    at = now;
  }
  return new Map(items.map((n) => [n.id, at.get(n.id)]));
}

// Lays out the members of one level: Map id -> centre.
function arrange(members, { edges, hints, size, gapOf, gap, pitch }) {
  // connected parts
  const root = new Map(members.map((k) => [k, k]));
  const find = (k) => { while (root.get(k) !== k) k = root.get(k); return k; };
  for (const e of edges) root.set(find(e.b), find(e.a));
  const parts = [...Map.groupBy(members, find).values()].map((list) => {
    const has = new Set(list);
    const mine = hints.filter((h) => has.has(h.id));
    const spots = component(list, { edges: edges.filter((e) => has.has(e.a)), hints: mine, size, gapOf, gap, pitch });
    const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const [k, p] of spots) {
      const { w, h } = size.get(k);
      box.x0 = Math.min(box.x0, p.x - w / 2); box.x1 = Math.max(box.x1, p.x + w / 2);
      box.y0 = Math.min(box.y0, p.y - h / 2); box.y1 = Math.max(box.y1, p.y + h / 2);
    }
    const xs = mine.map((h) => h.x).filter((x) => x !== null);
    return { list, spots, box, w: box.x1 - box.x0, h: box.y1 - box.y0, hint: xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null };
  });
  // parts side by side, in rows; those with edges to the outside by where these lead
  const hinted = parts.filter((p) => p.hint !== null).sort((p, q) => p.hint - q.hint);
  let next = 0;
  const order = parts.map((p) => (p.hint === null ? p : hinted[next++]));
  const between = (p, q) => Math.max(...p.list.flatMap((a) => q.list.map((b) => gapOf(a, b))));
  const area = parts.reduce((s, p) => s + (p.w + gap) * (p.h + gap), 0);
  const width = Math.max(...parts.map((p) => p.w), Math.sqrt(area * (hints.length ? ROW : ASPECT)));
  const out = new Map();
  let x = 0, y = 0, tall = 0, row = [];
  for (const p of order) {
    const g = row.length ? between(row[row.length - 1], p) : 0;
    if (row.length && x + g + p.w > width) { y += tall + gap; x = 0; tall = 0; row = []; } else x += g;
    for (const [k, q] of p.spots) out.set(k, { x: q.x - p.box.x0 + x, y: q.y - p.box.y0 + y });
    x += p.w; tall = Math.max(tall, p.h); row.push(p);
  }
  return out;
}

// Lays out one connected part of a level.
function component(list, { edges, hints, size, gapOf, gap, pitch }) {
  const index = new Map(list.map((k, i) => [k, i]));
  if (list.length === 1) return new Map([[list[0], { x: 0, y: 0 }]]);
  // links between boxes, those that lead back turned round
  const succ = list.map(() => []);
  for (const e of edges) { succ[index.get(e.a)].push(index.get(e.b)); }
  const mark = list.map(() => 0), back = new Set();
  const walk = (v) => {
    mark[v] = 1;
    for (const w of succ[v]) { if (mark[w] === 1) back.add(`${v} ${w}`); else if (!mark[w]) walk(w); }
    mark[v] = 2;
  };
  for (const v of list.keys()) if (!mark[v]) walk(v);
  const links = edges.map((e) => {
    const [a, b] = [index.get(e.a), index.get(e.b)];
    return back.has(`${a} ${b}`) ? { a: b, b: a, da: e.db, db: e.da, w: e.w, lines: e.lines } : { a, b, da: e.da, db: e.db, w: e.w, lines: e.lines };
  });

  const layer = layers(list.length, links, hints.map((h) => ({ v: index.get(h.id), out: h.out })));

  // nodes: the boxes, and the bends of long links; and the links between neighbouring layers
  const nodes = list.map((id, i) => ({ id, layer: layer[i], w: size.get(id).w, up: [], down: [], hint: [] }));
  for (const h of hints) if (h.x !== null) nodes[index.get(h.id)].hint.push({ x: h.x, d: h.d });
  const join = (p, q, dp, dq, w) => { p.down.push({ n: q, d: dq, own: dp, w }); q.up.push({ n: p, d: dp, own: dq, w }); };
  for (const l of links) {
    let [p, dp] = [nodes[l.a], l.da];
    for (let k = layer[l.a] + 1; k < layer[l.b]; k++) {
      const q = { id: null, layer: k, w: l.lines * pitch, up: [], down: [], hint: [] };
      nodes.push(q);
      join(p, q, dp, 0, l.w * CHAIN);
      [p, dp] = [q, 0];
    }
    join(p, nodes[l.b], dp, l.db, l.w * (p.id === null ? CHAIN : 1));
  }
  const rows = Array.from({ length: Math.max(...layer) + 1 }, () => []);
  // first order: as a walk down the links finds them
  const seen = new Set();
  const visit = (n) => { if (seen.has(n)) return; seen.add(n); rows[n.layer].push(n); for (const l of n.down) visit(l.n); };
  for (const n of nodes) if (!n.up.length) visit(n);
  const best = order(rows);
  places(best, (a, b) => (a.id === null || b.id === null ? LANE : gapOf(a.id, b.id)));

  // from top to bottom: each layer as high as its highest box, which are centred on it
  const out = new Map();
  let y = 0;
  for (const row of best) {
    const h = Math.max(0, ...row.filter((n) => n.id !== null).map((n) => size.get(n.id).h));
    for (const n of row) if (n.id !== null) out.set(n.id, { x: n.x, y: y + h / 2 });
    y += h + gap;
  }
  return out;
}

// The layer of each box: below all it is linked from, and where its links are shortest. A box with
// links to the outside is drawn to the top (they lead in) or the bottom (out).
function layers(n, links, hints) {
  const up = Array.from({ length: n }, () => []), down = Array.from({ length: n }, () => []);
  for (const l of links) { up[l.b].push(l); down[l.a].push(l); }
  const layer = new Array(n).fill(0), left = up.map((l) => l.length), queue = [];
  for (let v = 0; v < n; v++) if (!left[v]) queue.push(v);
  for (let k = 0; k < queue.length; k++) {
    for (const l of down[queue[k]]) {
      layer[l.b] = Math.max(layer[l.b], layer[queue[k]] + 1);
      if (!--left[l.b]) queue.push(l.b);
    }
  }
  const last = Math.max(...layer);
  const pull = new Array(n).fill(0); // > 0: down
  for (const h of hints) pull[h.v] += h.out ? HINT : -HINT;
  const sum = (list) => list.reduce((s, l) => s + l.w, 0);
  for (let round = 0, moved = true; moved && round < 2 * n; round++) {
    moved = false;
    // from the bottom up, so that what is below makes room first; then from the top
    for (const v of round % 2 ? queue : [...queue].reverse()) {
      const lo = up[v].length ? Math.max(...up[v].map((l) => layer[l.a])) + 1 : 0;
      const hi = down[v].length ? Math.min(...down[v].map((l) => layer[l.b])) - 1 : last;
      const by = sum(down[v]) - sum(up[v]) + pull[v];
      const to = by > 0 ? hi : by < 0 ? lo : layer[v];
      if (to !== layer[v]) { layer[v] = to; moved = true; }
    }
  }
  const used = [...new Set(layer)].sort((a, b) => a - b);
  return layer.map((k) => used.indexOf(k));
}

// Crossings between a layer and the one below it, by the weight of the links: for each link, from
// left to right, those before it that end further right.
function crossings(row) {
  const ends = row.flatMap((n) => [...n.down].sort((p, q) => p.own - q.own || spot(p) - spot(q))).map((l) => ({ at: spot(l), w: l.w }));
  const rank = new Map([...new Set(ends.map((e) => e.at))].sort((a, b) => a - b).map((x, i) => [x, i + 1]));
  const tree = new Float64Array(rank.size + 1); // (a Fenwick tree of the weights so far, by where they end)
  let sum = 0, total = 0;
  for (const e of ends) {
    let left = 0;
    for (let i = rank.get(e.at); i > 0; i -= i & -i) left += tree[i];
    sum += e.w * (total - left);
    total += e.w;
    for (let i = rank.get(e.at); i <= rank.size; i += i & -i) tree[i] += e.w;
  }
  return sum;
}
// where a link meets the box at its other end: the place of the box in its layer, and where on the box
const spot = (l) => l.n.pos + (l.n.w ? Math.max(-0.45, Math.min(0.45, l.d / l.n.w)) : 0);

// The order of each layer with the fewest crossings found.
function order(rows) {
  const number = () => { for (const row of rows) row.forEach((n, i) => { n.pos = i; }); };
  const count = () => rows.reduce((s, row, i) => (i < rows.length - 1 ? s + crossings(row) : s), 0);
  number();
  let best = rows.map((r) => [...r]), least = count();
  for (let sweep = 0; sweep < SWEEPS && least > 0; sweep++) {
    const down = sweep % 2 === 0;
    for (const row of down ? rows : [...rows].reverse()) {
      const goal = new Map(row.map((n) => {
        const list = down ? n.up : n.down;
        const w = list.reduce((s, l) => s + l.w, 0);
        return [n, w ? list.reduce((s, l) => s + l.w * (spot(l) - (n.w ? l.own / n.w : 0)), 0) / w : null];
      }));
      // those without neighbours there stay where they are
      const movable = row.filter((n) => goal.get(n) !== null).sort((p, q) => goal.get(p) - goal.get(q) || p.pos - q.pos);
      let k = 0;
      row.forEach((n, i) => { if (goal.get(n) !== null) row[i] = movable[k++]; });
      row.forEach((n, i) => { n.pos = i; });
    }
    swap(rows);
    const now = count();
    if (now < least) { least = now; best = rows.map((r) => [...r]); }
  }
  rows = best;
  number();
  return rows;
}

// Swaps neighbours wherever that saves crossings.
function swap(rows) {
  const between = (p, q) => { // crossings of the links of p with those of q, p being left of q
    let s = 0;
    for (const side of ['up', 'down']) for (const l of p[side]) for (const m of q[side]) if (spot(l) > spot(m)) s += l.w * m.w;
    return s;
  };
  for (let round = 0, better = true; better && round < 10; round++) {
    better = false;
    for (const row of rows) {
      for (let i = 1; i < row.length; i++) {
        const [p, q] = [row[i - 1], row[i]];
        if (between(q, p) < between(p, q)) {
          [row[i - 1], row[i]] = [q, p];
          [q.pos, p.pos] = [i - 1, i];
          better = true;
        }
      }
    }
  }
}

// Gives each node its x: as near the weighted mean of its neighbours as its layer lets it.
function places(rows, gapOf) {
  const gaps = rows.map((row) => row.map((n, i) => (i ? row[i - 1].w / 2 + gapOf(row[i - 1], n) + n.w / 2 : 0)));
  rows.forEach((row, r) => { let x = 0; row.forEach((n, i) => { x += gaps[r][i]; n.x = x; }); const mid = x / 2; for (const n of row) n.x -= mid; });
  const fit = (row, r, sides, hinted) => {
    const goals = row.map((n) => {
      let w = 0, s = 0;
      for (const side of sides) for (const l of n[side]) { w += l.w; s += l.w * (l.n.x + l.d - l.own); }
      if (hinted) for (const h of n.hint) { w += HINT / 10; s += (HINT / 10) * (h.x - h.d); }
      return w ? { x: s / w, w } : { x: n.x, w: 0.01 };
    });
    // the nearest places that keep the gaps: nodes pushed together form a block, at the mean of
    // where its nodes want to be
    const blocks = [];
    let sum = 0;
    row.forEach((n, i) => {
      sum += gaps[r][i];
      let b = { from: i, w: goals[i].w, x: goals[i].x - sum };
      while (blocks.length && blocks[blocks.length - 1].x > b.x) {
        const a = blocks.pop();
        b = { from: a.from, w: a.w + b.w, x: (a.x * a.w + b.x * b.w) / (a.w + b.w) };
      }
      blocks.push(b);
    });
    let k = 0;
    sum = 0;
    row.forEach((n, i) => {
      sum += gaps[r][i];
      while (k + 1 < blocks.length && blocks[k + 1].from <= i) k++;
      n.x = blocks[k].x + sum;
    });
  };
  for (let round = 0; round < SETTLE; round++) {
    const down = round % 2 === 0, both = round >= SETTLE / 4;
    const all = [...rows.keys()];
    for (const r of down ? all : all.reverse()) fit(rows[r], r, both ? ['up', 'down'] : [down ? 'up' : 'down'], both);
  }
}

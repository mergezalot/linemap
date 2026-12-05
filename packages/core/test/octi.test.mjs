// Octilinear routing (splines=octilinear, src/octi.mjs), with every routing preset, on every example:
// routes run at multiples of 45 degrees, keep out of boxes that are not their ends, never lie on
// top of one another, and pass through their `via` points.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow, layout, render, SPLINES, ROUTINGS } from '../index.mjs';
import { exampleFlows, readFlow } from '../../../scripts/flows.mjs';
import { STYLE } from '../src/model.mjs';
import { outline } from '../src/route.mjs';

// Does segment a-b pass through the convex polygon `poly` (shrunk by 1 px)? Sampled every 2 px.
function crosses(a, b, poly) {
  const c = poly.reduce((s, p) => ({ x: s.x + p.x / poly.length, y: s.y + p.y / poly.length }), { x: 0, y: 0 });
  const inside = (x, y) => poly.every((p, k) => {
    const q = poly[(k + 1) % poly.length];
    const cross = (q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x);
    const side = (q.x - p.x) * (c.y - p.y) - (q.y - p.y) * (c.x - p.x);
    return cross * Math.sign(side) > Math.hypot(q.x - p.x, q.y - p.y); // more than 1 px in
  });
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2));
  for (let k = 0; k <= n; k++) if (inside(a.x + (b.x - a.x) * k / n, a.y + (b.y - a.y) * k / n)) return true;
  return false;
}

const octilinear = (text, options = {}) => layout(parseFlow(text), { splines: 'octilinear', ...options });
const segments = (path) => path.slice(1).map((b, i) => [path[i], b]);
const inLine = (a, b) => {
  const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
  return dx < 0.05 || dy < 0.05 || Math.abs(dx - dy) < 0.05;
};

for (const [dot, routing] of exampleFlows().flatMap((d) => Object.keys(ROUTINGS).map((r) => [d, r]))) {
  const model = octilinear(readFlow(dot), { routing });
  const name = `${dot} (${routing})`;

  test(`${name}: every route runs at a multiple of 45 degrees`, () => {
    for (const e of model.edges) {
      for (const [a, b] of segments(e.path)) assert.ok(inLine(a, b), `edge ${e.id}: (${a.x}, ${a.y}) to (${b.x}, ${b.y})`);
    }
  });

  test(`${name}: routes keep out of boxes that are not their ends`, () => {
    const boxes = [...model.items.values()].filter((n) => n.kind !== 'legend');
    for (const e of model.edges) {
      for (const n of boxes) {
        if (n.id === e.from || n.id === e.to) continue;
        const poly = outline(n);
        for (const [a, b] of segments(e.path)) assert.ok(!crosses(a, b, poly), `edge ${e.id} runs through ${n.id}`);
      }
    }
  });

  test(`${name}: no two bundles lie on top of one another`, () => {
    // parallel pieces of two segs of the network (routes that share a corridor are one seg there),
    // as drawn (moved sideways to line up with a wider one), side by side along a stretch longer
    // than a bundle is wide, must be at least half of both widths apart
    const pieces = model.net.segs.filter((e) => !e.inner).flatMap((e) => segments(e.centre).map(([a, b]) => ({ e, a, b, w: e.lines.length * STYLE.linePitch })));
    for (let i = 0; i < pieces.length; i++) {
      for (let k = i + 1; k < pieces.length; k++) {
        const p = pieces[i], q = pieces[k];
        if (p.e === q.e) continue;
        const L = Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y);
        const u = { x: (p.b.x - p.a.x) / L, y: (p.b.y - p.a.y) / L };
        const v = { x: q.b.x - q.a.x, y: q.b.y - q.a.y };
        if (Math.abs(u.x * v.y - u.y * v.x) > 1e-6 * Math.hypot(v.x, v.y)) continue; // not parallel
        const t0 = (q.a.x - p.a.x) * u.x + (q.a.y - p.a.y) * u.y, t1 = (q.b.x - p.a.x) * u.x + (q.b.y - p.a.y) * u.y;
        const shared = Math.min(L, Math.max(t0, t1)) - Math.max(0, Math.min(t0, t1));
        const apart = Math.abs((q.a.x - p.a.x) * u.y - (q.a.y - p.a.y) * u.x);
        if (shared > Math.max(p.w, q.w)) {
          assert.ok(apart >= (p.w + q.w) / 2 - 0.5, `segs ${p.e.id} (${p.e.edges.map((u) => u.e.id)}) and ${q.e.id} (${q.e.edges.map((u) => u.e.id)}) are ${apart.toFixed(1)} px apart over ${shared.toFixed(0)} px`);
        }
      }
    }
  });
}

test('a route passes through its via points, at 45 degrees too', () => {
  const model = octilinear(`digraph g {
    subgraph lines { A }
    a [pos="0,0"]  b [pos="900,500"]
    a -> b [lines=A, via="300,250 600,250"]
  }`);
  const [e] = model.edges;
  for (const [x, y] of [[300, 250], [600, 250]]) {
    assert.ok(segments(e.path).some(([a, b]) => Math.abs((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) < 1e-6 * Math.hypot(b.x - a.x, b.y - a.y)
      && Math.min(a.x, b.x) - 0.5 <= x && x <= Math.max(a.x, b.x) + 0.5 && Math.min(a.y, b.y) - 0.5 <= y && y <= Math.max(a.y, b.y) + 0.5), `misses ${x},${y}`);
  }
  for (const [a, b] of segments(e.path)) assert.ok(inLine(a, b));
});

test('a diagonal neighbour is reached with a 45-degree run', () => {
  const model = octilinear(`digraph g { subgraph lines { A } a [pos="0,0"]  b [pos="600,600"]  a -> b [lines=A] }`);
  const [e] = model.edges;
  assert.ok(segments(e.path).some(([a, b]) => Math.abs(b.x - a.x) > 100 && Math.abs(Math.abs(b.x - a.x) - Math.abs(b.y - a.y)) < 0.05), JSON.stringify(e.path));
});

test('with corners a diagonal neighbour is reached at a corner; without, at a side', () => {
  const text = `digraph g { subgraph lines { A } a [pos="0,0"]  b [pos="600,600"]  a -> b [lines=A] }`;
  const diagonalEnds = (corners) => {
    const [e] = octilinear(text, { corners }).edges, p = e.path;
    const diagonal = (u, v) => Math.abs(u.x - v.x) > 0.5 && Math.abs(u.y - v.y) > 0.5;
    return [diagonal(p[0], p[1]), diagonal(p.at(-1), p.at(-2))];
  };
  // (boxes are wider than tall, so their corners are not on one 45-degree line: one end may jog)
  assert.ok(diagonalEnds(true).includes(true));
  assert.deepEqual(diagonalEnds(false), [false, false]);
});

test('with a pull two bundles from one box run side by side, tight, before they part', () => {
  // a fans out to b and c, far off in the same direction: the two bundles should leave together
  const text = `digraph g { subgraph lines { A B } a [pos="0,0"]  b [pos="1200,500"]  c [pos="1200,800"]
    a -> b [lines=A]  a -> c [lines=B] }`;
  const together = (pull) => {
    const [p, q] = octilinear(text, { pull }).edges;
    // the longest stretch along which the two run parallel within a bundle's width and a bit
    let best = 0;
    for (const [a, b] of segments(p.path)) {
      for (const [c, d] of segments(q.path)) {
        const L = Math.hypot(b.x - a.x, b.y - a.y), u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
        if (Math.abs(u.x * (d.y - c.y) - u.y * (d.x - c.x)) > 1e-6) continue;
        if (Math.abs((c.x - a.x) * u.y - (c.y - a.y) * u.x) > STYLE.linePitch + 4) continue;
        const t0 = (c.x - a.x) * u.x + (c.y - a.y) * u.y, t1 = (d.x - a.x) * u.x + (d.y - a.y) * u.y;
        best = Math.max(best, Math.min(L, Math.max(t0, t1)) - Math.max(0, Math.min(t0, t1)));
      }
    }
    return best;
  };
  // (a small pull only settles ties: here the second bundle cannot leave by the same side)
  assert.ok(together(50) > 300, `together for ${together(50).toFixed(0)} px`);
});

test('splines=octilinear in the file, or the layout option, picks the router; the option wins', () => {
  const dot = (attr) => `digraph g { ${attr} subgraph lines { A } a [pos="0,0"]  b [pos="600,600"]  a -> b [lines=A] }`;
  const diagonal = (model) => model.edges[0].path.some((p, i, all) => i && Math.abs(p.x - all[i - 1].x) > 1 && Math.abs(p.y - all[i - 1].y) > 1);
  assert.equal(parseFlow(dot('')).splines, 'ortho');
  assert.equal(parseFlow(dot('splines=ortho')).splines, 'ortho');
  assert.equal(parseFlow(dot('splines=spline')).splines, 'ortho'); // Graphviz's other values: right angles
  assert.ok(diagonal(layout(parseFlow(dot('splines=octilinear')))));
  assert.ok(!diagonal(layout(parseFlow(dot('splines=octilinear')), { splines: 'ortho' })));
  assert.ok(diagonal(layout(parseFlow(dot('')), { splines: 'octilinear' })));
  assert.deepEqual(SPLINES, ['ortho', 'octilinear']);
  assert.throws(() => layout(parseFlow(dot('')), { splines: 'curved' }), /layout: splines must be ortho or octilinear, not "curved"/);
});

test('routing: a preset in the file, changed by pull and corners; layout options win', () => {
  const dot = (attr) => `digraph g { splines=octilinear ${attr} subgraph lines { A } a [pos="0,0"]  b [pos="600,600"]  a -> b [lines=A] }`;
  const routing = (attr, options) => layout(parseFlow(dot(attr)), options).routing;
  assert.deepEqual(Object.keys(ROUTINGS), ['balanced', 'transit', 'direct']);
  assert.deepEqual(routing(''), { name: 'balanced', ...ROUTINGS.balanced });
  assert.deepEqual(routing('routing=transit'), { name: 'transit', pull: 50, corners: true });
  assert.deepEqual(routing('routing=transit pull=20'), { name: 'transit', pull: 20, corners: true });
  assert.deepEqual(routing('pull="25%" corners=true'), { name: 'balanced', pull: 25, corners: true });
  // a preset named in the options starts afresh from its settings; pull and corners there change it
  assert.deepEqual(routing('pull=20 corners=true', { routing: 'direct' }), { name: 'direct', pull: 0, corners: false });
  assert.deepEqual(routing('routing=transit', { pull: 5 }), { name: 'transit', pull: 5, corners: true });
  assert.deepEqual(routing('', { routing: 'direct', corners: true }), { name: 'direct', pull: 0, corners: true });
  assert.throws(() => parseFlow(dot('routing=fast')), /graph: routing must be one of balanced, transit, direct, not "fast"/);
  assert.throws(() => parseFlow(dot('pull=80')), /graph: pull must be a number from 0 to 50, not "80"/);
  assert.throws(() => parseFlow(dot('corners=yes')), /graph: corners must be true or false, not "yes"/);
  assert.throws(() => layout(parseFlow(dot('')), { pull: -1 }), /layout: pull must be a number from 0 to 50/);
});

test('octilinear routing is deterministic', () => {
  const text = readFlow('examples/postal.dot');
  assert.equal(render(octilinear(text)), render(octilinear(text)));
  for (const routing of Object.keys(ROUTINGS)) assert.equal(render(octilinear(text, { routing })), render(octilinear(text, { routing })));
});

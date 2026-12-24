// The router (src/router.mjs), at right angles and, with several settings, in 8 directions, on
// every example: routes run only at those angles, keep out of boxes that are not their ends, never
// lie on top of one another, and pass through their `via` points.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow, layout, render, SPLINES, EXITS, DEFAULT_ROUTING } from '../index.mjs';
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
const ortho = (text, options = {}) => layout(parseFlow(text), { splines: 'ortho', ...options });
const segments = (path) => path.slice(1).map((b, i) => [path[i], b]);
const inLine = (a, b) => {
  const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
  return dx < 0.05 || dy < 0.05 || Math.abs(dx - dy) < 0.05;
};

const square = (a, b) => Math.abs(b.x - a.x) < 0.05 || Math.abs(b.y - a.y) < 0.05;

// (the studio's presets, and no pull)
const SETTINGS = { zurich: {}, tokyo: { pull: 50, exits: 'octilinear' }, 'pull 0': { pull: 0 } };
for (const [dot, routing] of exampleFlows().flatMap((d) => ['right angles', ...Object.keys(SETTINGS)].map((r) => [d, r]))) {
  const right = routing === 'right angles';
  const model = right ? ortho(readFlow(dot)) : octilinear(readFlow(dot), SETTINGS[routing]);
  const name = `${dot} (${routing})`;

  test(`${name}: every route runs at a multiple of ${right ? 90 : 45} degrees`, () => {
    for (const e of model.edges) {
      for (const [a, b] of segments(e.path)) assert.ok((right ? square : inLine)(a, b), `edge ${e.id}: (${a.x}, ${a.y}) to (${b.x}, ${b.y})`);
    }
  });

  test(`${name}: routes keep out of boxes that are not their ends`, () => {
    const boxes = [...model.items.values()];
    for (const e of model.edges) {
      for (const n of boxes) {
        if (n.id === e.from || n.id === e.to) continue;
        const poly = outline(n);
        for (const [a, b] of segments(e.path)) assert.ok(!crosses(a, b, poly), `edge ${e.id} runs through ${n.id}`);
      }
    }
  });

  test(`${name}: no two lines lie on top of one another`, () => {
    // straight pieces of two lines, as drawn, side by side for more than a corner's worth
    const pieces = model.edges.flatMap((e) => [...e.lanes].flatMap(([line, { pts }]) => segments(pts).map(([a, b]) => ({ e, line, a, b }))));
    for (let i = 0; i < pieces.length; i++) {
      for (let k = i + 1; k < pieces.length; k++) {
        const p = pieces[i], q = pieces[k];
        if (p.line === q.line) continue;
        const L = Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y);
        const u = { x: (p.b.x - p.a.x) / L, y: (p.b.y - p.a.y) / L };
        const v = { x: q.b.x - q.a.x, y: q.b.y - q.a.y };
        if (Math.abs(u.x * v.y - u.y * v.x) > 1e-6 * Math.hypot(v.x, v.y)) continue; // not parallel
        const t0 = (q.a.x - p.a.x) * u.x + (q.a.y - p.a.y) * u.y, t1 = (q.b.x - p.a.x) * u.x + (q.b.y - p.a.y) * u.y;
        const shared = Math.min(L, Math.max(t0, t1)) - Math.max(0, Math.min(t0, t1));
        const apart = Math.abs((q.a.x - p.a.x) * u.y - (q.a.y - p.a.y) * u.x);
        if (shared > 2 * STYLE.linePitch) {
          assert.ok(apart >= STYLE.linePitch - 0.5, `${p.line.id} on ${p.e.id} and ${q.line.id} on ${q.e.id} are ${apart.toFixed(1)} px apart over ${shared.toFixed(0)} px, at (${p.a.x.toFixed(0)}, ${p.a.y.toFixed(0)})`);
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

test('with octilinear exits a diagonal neighbour is reached at a corner; without, at a side', () => {
  const text = `digraph g { subgraph lines { A } a [pos="0,0"]  b [pos="600,600"]  a -> b [lines=A] }`;
  const diagonalEnds = (exits) => {
    const [e] = octilinear(text, { exits }).edges, p = e.path;
    const diagonal = (u, v) => Math.abs(u.x - v.x) > 0.5 && Math.abs(u.y - v.y) > 0.5;
    return [diagonal(p[0], p[1]), diagonal(p.at(-1), p.at(-2))];
  };
  // (boxes are wider than tall, so their corners are not on one 45-degree line: one end may jog)
  assert.ok(diagonalEnds('octilinear').includes(true));
  assert.deepEqual(diagonalEnds('ortho'), [false, false]);
});

test('with octilinear exits a straight diagonal joins boxes whose corners are not quite on one', () => {
  // (each of these once ran diagonally, level for 40 px, and diagonally again)
  const m = octilinear(readFlow('examples/europe.dot'), SETTINGS.tokyo);
  for (const id of ['ulm->muenchen', 'wuerzburg->nuernberg', 'nuernberg->regensburg', 'strasbourg->mulhouse', 'lausanne->geneve']) {
    const { path } = m.edges.find((e) => e.id === id);
    assert.equal(path.length, 2, `${id} runs ${path.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')}`);
  }
});

test('with octilinear exits a line does not leave a box over the lines that leave its side', () => {
  // the straight way from Olten to Bern leaves Olten's left side, where the lines from Basel come in
  const m = octilinear(readFlow('examples/europe.dot'), SETTINGS.tokyo);
  const olten = m.items.get('olten'), left = olten.x - olten.w / 2;
  // where the lines of an edge pass that side
  const at = (id) => [...m.edges.find((e) => e.id === id).lanes.values()].flatMap(({ pts }) => segments(pts)
    .filter(([p, q]) => p.x !== q.x && (p.x - left) * (q.x - left) <= 0)
    .map(([p, q]) => p.y + (q.y - p.y) * (left - p.x) / (q.x - p.x))).filter((y) => Math.abs(y - olten.y) <= olten.h / 2);
  const basel = at('basel->olten');
  assert.equal(basel.length, 3);
  for (const y of at('olten->bern')) for (const b of basel) assert.ok(Math.abs(y - b) >= STYLE.linePitch - 0.5, `a line to Bern leaves ${Math.abs(y - b).toFixed(1)} px from one from Basel`);
});

test('with octilinear exits large boxes at the edge of the map can be left at their corners', () => {
  for (const [w, h] of [[2, 30], [30, 2], [30, 30]]) {
    const m = octilinear(`digraph g { subgraph lines { A } a [pos="0,0", width=${w}, height=${h}]  b [pos="3400,2900"]  a -> b [lines=A]  b -> a [lines=A] }`, SETTINGS.tokyo);
    for (const e of m.edges) assert.ok(e.path.length > 1 && segments(e.path).every(([p, q]) => inLine(p, q)), e.id);
  }
});

// The turns of a path, in degrees; clockwise ones are above 0.
const turns = (path) => segments(path).slice(1).map(([a, b], i) => {
  const [p, q] = segments(path)[i];
  const u = { x: q.x - p.x, y: q.y - p.y }, v = { x: b.x - a.x, y: b.y - a.y };
  return Math.round(Math.atan2(u.x * v.y - u.y * v.x, u.x * v.x + u.y * v.y) * 180 / Math.PI);
}).filter(Boolean);

test('at 45 degrees a line goes round a box in its way with two turns by one angle, and no line turns more than 4 times', () => {
  for (const [name, settings] of Object.entries(SETTINGS)) {
    const m = octilinear(readFlow('examples/europe.dot'), settings);
    // Utrecht is halfway between the two (this one once turned 7 times)
    const way = turns(m.edges.find((e) => e.id === 'rotterdam->amsterdam').path);
    assert.equal(way.length, 2, `${name}: turns by ${way.join(', ')}`);
    assert.equal(new Set(way.map(Math.abs)).size, 1, `${name}: turns by ${way.join(', ')}`);
    for (const e of m.edges) assert.ok(turns(e.path).length <= 4, `${name}: ${e.id} turns by ${turns(e.path).join(', ')}`);
  }
});

test('at 45 degrees a line does not run through a box that stands close to its ends', () => {
  // (30 px of room above b and below it)
  for (const [name, settings] of Object.entries(SETTINGS)) {
    const m = octilinear(`digraph g { subgraph lines { A } a [pos="0,0"]  b [pos="0,200"]  c [pos="0,400"]  a -> c [lines=A] }`, settings);
    const [e] = m.edges;
    assert.ok(!segments(e.path).some(([p, q]) => crosses(p, q, outline(m.items.get('b')))), `${name}: ${JSON.stringify(e.path)}`);
  }
});

test('at 45 degrees a line goes round a box on the side where no line is in its way', () => {
  // a to c, round b, whose line to d or e leaves on one side
  for (const [to, x] of [['d', 700], ['e', -700]]) {
    for (const [name, settings] of Object.entries(SETTINGS)) {
      const m = octilinear(`digraph g { subgraph lines { A B } a [pos="0,0"]  b [pos="0,300"]  c [pos="0,600"]  ${to} [pos="${x},300"]
        a -> c [lines=A]  b -> ${to} [lines=B] }`, settings);
      const { path } = m.edges.find((e) => e.id === 'a->c');
      const { x: mid } = m.items.get('b');
      assert.ok(path.every((p) => Math.sign(p.x - mid) !== Math.sign(x)), `${name}: round b on the side of ${to}`);
      // out, along b and back in, by one angle
      assert.ok(turns(path).length <= 4 && new Set(turns(path).map(Math.abs)).size === 1, `${name}: turns by ${turns(path).join(', ')}`);
    }
  }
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

test('routing: pull and exits in the file; layout options win', () => {
  const dot = (attr) => `digraph g { splines=octilinear ${attr} subgraph lines { A } a [pos="0,0"]  b [pos="600,600"]  a -> b [lines=A] }`;
  const routing = (attr, options) => layout(parseFlow(dot(attr)), options).routing;
  assert.deepEqual(EXITS, ['ortho', 'octilinear']);
  assert.deepEqual(DEFAULT_ROUTING, { pull: 30, exits: 'ortho' });
  assert.deepEqual(routing(''), DEFAULT_ROUTING);
  assert.deepEqual(routing('pull="25%" exits=octilinear'), { pull: 25, exits: 'octilinear' });
  assert.deepEqual(routing('exits=octilinear', { pull: 5 }), { pull: 5, exits: 'octilinear' });
  assert.deepEqual(routing('pull=20 exits=octilinear', { exits: 'ortho' }), { pull: 20, exits: 'ortho' });
  assert.throws(() => parseFlow(dot('pull=80')), /graph: pull must be a number from 0 to 50, not "80"/);
  assert.throws(() => parseFlow(dot('exits=yes')), /graph: exits must be ortho or octilinear, not "yes"/);
  assert.throws(() => layout(parseFlow(dot('')), { pull: -1 }), /layout: pull must be a number from 0 to 50/);
  assert.throws(() => layout(parseFlow(dot('')), { exits: 'all' }), /layout: exits must be ortho or octilinear, not "all"/);
});

test('at right angles boxes that face each other are joined by a straight line, and no route has a needless jog', () => {
  // b is a little lower than a: the line leaves both off their middle instead of bending twice
  const [e] = ortho('digraph g { subgraph lines { A } a [pos="0,0"]  b [pos="500,30"]  a -> b [lines=A] }').edges;
  assert.equal(e.path.length, 2);
  // a container's side is as good anywhere
  const m = ortho(`digraph g { subgraph lines { A }
    subgraph cluster_c { label="C"  a [pos="0,0"]  b [pos="400,0"] }  d [pos="150,500"]  cluster_c -> d [lines=A] }`);
  assert.equal(m.edges[0].path.length, 2);
});

test('at right angles lines into a box and lines out of it to another one keep apart', () => {
  const m = ortho(`digraph g { subgraph lines { A B } a [pos="0,0"]  b [pos="600,-300"]  c [pos="600,300"]
    a -> b [lines=A]  c -> a [lines=B] }`);
  const [p, q] = [m.edges[0].path[0], m.edges[1].path.at(-1)];
  assert.ok(Math.hypot(p.x - q.x, p.y - q.y) > STYLE.linePitch + 1, JSON.stringify([p, q]));
});

// each at right angles and with every preset
const PAIRS = {
  'side by side': 'a [pos="0,0"]  b [pos="700,0"]',
  'not quite level': 'a [pos="0,0"]  b [pos="700,60"]',
  'off to the side': 'a [pos="0,0"]  b [pos="700,500"]',
  'round a box': 'a [pos="0,0"]  x [pos="500,0"]  b [pos="1000,0"]',
  'at a diamond': 'a [pos="0,0"]  b [pos="700,0", shape=diamond]',
  'at a person': 'a [pos="0,0", shape=person]  b [pos="700,400"]',
  'at a container': 'subgraph cluster_a { p [pos="0,0"]  q [pos="0,300"] }  b [pos="700,150"]',
};
for (const [name, boxes] of Object.entries(PAIRS)) {
  test(`edges both ways between two boxes run in one bundle: ${name}`, () => {
    const a = boxes.includes('cluster_a') ? 'cluster_a' : 'a';
    const text = `digraph g { subgraph lines { A B C }  ${boxes}  ${a} -> b [lines="A B"]  b -> ${a} [lines="C"] }`;
    for (const [preset, m] of [['ortho', ortho(text)], ...Object.entries(SETTINGS).map(([k, o]) => [k, octilinear(text, o)])]) {
      const [there, back] = m.edges;
      assert.deepEqual(there.route.map((r) => r.seg.id), back.route.map((r) => r.seg.id).reverse(), preset);
      for (const { seg } of there.route) assert.equal(seg.lanes.length, 3, preset);
      // each line on a lane of its own, side by side
      const starts = [...there.strands.map((s) => s.start.p), ...back.strands.map((s) => s.end.p)];
      starts.forEach((p, i) => starts.slice(i + 1).forEach((q) => assert.ok(Math.hypot(p.x - q.x, p.y - q.y) > STYLE.linePitch - 0.1, `${preset} ${JSON.stringify(starts)}`)));
      render(m);
    }
  });
}

test('a line that runs both ways between two boxes has a lane for each way', () => {
  for (const splines of SPLINES) {
    const m = layout(parseFlow('digraph g { subgraph lines { A } a [pos="0,0"]  b [pos="700,0"]  a -> b -> a [lines=A] }'), { splines });
    assert.deepEqual(m.net.segs.map((s) => s.lanes.map((l) => l.forward).sort()), [[false, true]]);
  }
});

test('edges both ways part where only one has a via point, and stay together where both have the same', () => {
  const both = (there, back) => `digraph g { subgraph lines { A B } a [pos="0,0"]  b [pos="700,0"]
    a -> b [lines=A${there}]  b -> a [lines=B${back}] }`;
  for (const splines of SPLINES) {
    const shared = (text) => { const [p, q] = layout(parseFlow(text), { splines }).edges; return p.route.some((r) => q.route.some((s) => s.seg === r.seg)); };
    assert.equal(shared(both('', ', via="350,300"')), false, splines);
    assert.equal(shared(both(', via="200,300 500,300"', ', via="500,300 200,300"')), true, splines);
  }
});

test('at right angles a route meets a diamond at its corners, and passes through its via points', () => {
  const m = ortho(`digraph g { subgraph lines { A B } d [shape=diamond, label="ok?", pos="3,7"]  a [pos="503,7"]  b [pos="211,413"]
    d -> a [lines=A]  d -> b [lines=B, via="3,205"] }`);
  const d = m.items.get('d'), [p, q] = m.edges.map((e) => e.path);
  assert.deepEqual([p[0], p[1].y], [{ x: 3 + d.w / 2, y: 7 }, 7]);
  assert.deepEqual(q[0], { x: 3, y: 7 + d.h / 2 });
  assert.ok(segments(q).some(([a, b]) => a.x === 3 && b.x === 3 && a.y <= 205 && b.y >= 205), JSON.stringify(q));
});

test('ends on one point and boxes on top of each other still get a path', () => {
  for (const splines of SPLINES) {
    const m = layout(parseFlow(`digraph g { subgraph lines { A } a [pos="0,0"]  b [pos="0,0"]  c [pos="300,0"]
      a -> b [lines=A]  a -> c [lines=A] }`), { splines });
    for (const e of m.edges) {
      assert.ok(e.path.length > 1 && e.path.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)), `${splines} ${e.id}`);
    }
    render(m);
  }
});

test('routing is deterministic', () => {
  const text = readFlow('examples/postal.dot');
  assert.equal(render(ortho(text)), render(ortho(text)));
  for (const o of Object.values(SETTINGS)) assert.equal(render(octilinear(text, o)), render(octilinear(text, o)));
});

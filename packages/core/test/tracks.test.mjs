// The tracks lines keep along corridors (src/tracks.mjs): lines leave a box in the order they part,
// cross only where they have to, run on straight where others join or leave them, and turn side by
// side. And that the router (src/router.mjs) leaves them the room for it at the sides of boxes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow, layout } from '../index.mjs';
import { readFlow } from '../../../scripts/flows.mjs';
import { STYLE } from '../src/model.mjs';

const model = (body) => layout(parseFlow(`digraph g { splines=octilinear\n${body} }`));
const edge = (m, from, to) => m.edges.find((e) => e.from === from && e.to === to);
const laneOf = (e, id) => [...e.lanes].find(([l]) => l.id === id)[1].pts;
const pieces = (m) => m.edges.flatMap((e) => [...e.lanes].flatMap(([line, { pts }]) => pts.slice(1).map((b, i) => ({ line, a: pts[i], b }))));
// where lines of the model cross one another, outside its boxes
function crossings(m) {
  const all = pieces(m), out = [];
  const inBox = (p) => [...m.items.values()].some((n) => Math.abs(p.x - n.x) <= n.w / 2 && Math.abs(p.y - n.y) <= n.h / 2);
  all.forEach((p, i) => all.slice(i + 1).forEach((q) => {
    if (p.line === q.line) return;
    const r = { x: p.b.x - p.a.x, y: p.b.y - p.a.y }, w = { x: q.b.x - q.a.x, y: q.b.y - q.a.y };
    const den = r.x * w.y - r.y * w.x;
    if (Math.abs(den) < 1e-6) return;
    const d = { x: q.a.x - p.a.x, y: q.a.y - p.a.y };
    const t = (d.x * w.y - d.y * w.x) / den, u = (d.x * r.y - d.y * r.x) / den;
    const at = { x: p.a.x + r.x * t, y: p.a.y + r.y * t };
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && !inBox(at)) out.push({ ...at, lines: `${p.line.id} ${q.line.id}` });
  }));
  return out;
}

test('lines leave a box in the order they part, whatever the order they are listed in', () => {
  for (const lines of ['A B C D', 'D B A C', 'C D A B']) {
    const m = model(`subgraph lines { ${lines} }
      a [pos="0,0"]  b [pos="1600,-600"]  c [pos="1600,-200"]  d [pos="1600,200"]  e [pos="1600,600"]
      a -> b [lines=A]  a -> c [lines=B]  a -> d [lines=C]  a -> e [lines=D]`);
    assert.deepEqual(crossings(m), [], lines);
  }
});

test('lines that run on through a box together do not cross on either side of it', () => {
  const m = model(`subgraph lines { A B C }
    x [pos="0,-400"]  y [pos="0,0"]  z [pos="0,400"]  a [pos="800,0"]  b [pos="1600,0"]
    p [pos="2400,400"]  q [pos="2400,0"]  r [pos="2400,-400"]
    x -> a -> b -> r [lines=A]  y -> a -> b -> q [lines=B]  z -> a -> b -> p [lines=C]`);
  assert.deepEqual(crossings(m), []);
  const ys = ['A', 'B', 'C'].map((id) => laneOf(edge(m, 'a', 'b'), id)[0].y);
  assert.deepEqual(ys, [...ys].sort((p, q) => p - q));
});

test('lines that have to swap cross once', () => {
  const m = model(`subgraph lines { A B }
    x [pos="0,-400"]  z [pos="0,400"]  a [pos="800,0"]  b [pos="1600,0"]  p [pos="2400,400"]  r [pos="2400,-400"]
    x -> a -> b -> p [lines=A]  z -> a -> b -> r [lines=B]`);
  assert.ok(crossings(m).length <= 1);
});

test('a line runs on straight where others leave it', () => {
  const m = model(`subgraph lines { A B C }
    a [pos="0,0"]  b [pos="1600,0"]  c [pos="1600,400"]  d [pos="1600,800"]
    a -> b [lines=A]  a -> c [lines=B]  a -> d [lines=C]`);
  assert.ok(m.net.nodes.size, 'they share a corridor');
  assert.equal(laneOf(edge(m, 'a', 'b'), 'A').length, 2);
});

test('lines that turn together stay side by side', () => {
  const m = model(`subgraph lines { A B C }
    a [pos="0,0"]  b [pos="1200,600"]
    a -> b [lines="A B C"]`);
  const e = edge(m, 'a', 'b');
  const lanes = ['A', 'B', 'C'].map((id) => laneOf(e, id));
  assert.ok(lanes[0].length > 2, 'the route turns');
  // from a line to the next: one pitch on every straight piece
  for (let k = 1; k < 3; k++) {
    lanes[0].slice(1).forEach((_, i) => {
      const [a, b] = lanes[k - 1].slice(i, i + 2), c = lanes[k][i];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const apart = Math.abs((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / L;
      assert.ok(Math.abs(apart - STYLE.linePitch) < 0.01, `${apart} px`);
    });
  }
});

test('a line passes straight by where a wide bundle leaves the same side of a box', () => {
  // (the bundle's route starts further from the box than the line's)
  const m = model(`subgraph lines { A B C D E }
    a [pos="0,0"]  b [pos="1000,0"]  c [pos="400,500"]  d [pos="600,500"]
    a -> b [lines=A]  a -> c [lines="B C D E"]  d -> b [lines="B C D E"]`);
  assert.equal(laneOf(edge(m, 'a', 'b'), 'A').length, 2);
});

test('lines that run together into one box do not cross on the way', () => {
  // (three lines into Lyon once turned off their corridor at three places, and crossed)
  const m = layout(parseFlow(readFlow('examples/europe.dot')));
  const hits = crossings(m);
  const runs = m.edges.map((e) => new Set(e.visits.map((v) => v.run)));
  const near = (e, id, at) => [...e.lanes].some(([l, { pts }]) => l.id === id && pts.slice(1).some((b, i) => {
    const a = pts[i], L = Math.hypot(b.x - a.x, b.y - a.y) || 1, t = ((at.x - a.x) * (b.x - a.x) + (at.y - a.y) * (b.y - a.y)) / L;
    return t > -0.1 && t < L + 0.1 && Math.abs((at.x - a.x) * (b.y - a.y) - (at.y - a.y) * (b.x - a.x)) / L < 0.1;
  }));
  m.edges.forEach((e, i) => m.edges.slice(i + 1).forEach((o, k) => {
    if (e.to !== o.to || ![...runs[i]].some((r) => runs[i + 1 + k].has(r))) return;
    for (const h of hits) {
      const [p, q] = h.lines.split(' ');
      assert.ok(!(near(e, p, h) && near(o, q, h)) && !(near(e, q, h) && near(o, p, h)), `${h.lines} cross on the way to ${e.to}, at (${h.x.toFixed(0)}, ${h.y.toFixed(0)})`);
    }
  }));
});

test('no side of a box takes more lines than fit on it while others are free', () => {
  // 24 lines, 216 px, to boxes on the right: its side has room for 18
  const ids = [...'ABCDEFGHIJKLMNOPQRSTUVWX'];
  const m = model(`subgraph lines { ${ids.join(' ')} }
    a [pos="0,0"]
    ${Array.from({ length: 8 }, (_, i) => `n${i} [pos="1600,${(i - 3.5) * 500}"]  a -> n${i} [lines="${ids.slice(3 * i, 3 * i + 3).join(' ')}"]`).join('\n')}`);
  const a = m.items.get('a');
  const starts = m.edges.flatMap((e) => [...e.lanes.values()].map(({ pts: [p] }) => p));
  const right = starts.filter((p) => p.x >= a.x + a.w / 2 - 1);
  assert.ok(right.length < starts.length, 'some leave by another side');
  for (const p of right) assert.ok(Math.abs(p.y - a.y) <= a.h / 2, `a line leaves ${Math.abs(p.y - a.y)} px from the middle of the side`);
});

test('a corridor does not squeeze between two boxes that leave no room for all its lines', () => {
  // (on the map of Europe lines from Paris once ran through a corner of Orléans)
  const m = model(`subgraph lines { A B C D E F }
    a [pos="0,0"]  b [pos="2000,0"]  p [pos="1000,-110"]  q [pos="1000,110"]
    a -> b [lines=A]  c [pos="0,400"]  d [pos="2000,400"]
    a -> d [lines="B C"]  c -> b [lines="D E F"]`);
  const { lineWidth } = STYLE;
  for (const { line, a, b } of pieces(m)) {
    for (const n of [m.items.get('p'), m.items.get('q')]) {
      for (let k = 0; k <= 200; k++) {
        const x = a.x + (b.x - a.x) * k / 200, y = a.y + (b.y - a.y) * k / 200;
        assert.ok(Math.max(Math.abs(x - n.x) - n.w / 2, Math.abs(y - n.y) - n.h / 2) >= lineWidth / 2 - 0.5, `${line.id} runs into ${n.id}`);
      }
    }
  }
});

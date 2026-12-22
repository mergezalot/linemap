// Placement of boxes without a `pos` (src/layered.mjs, by src/place.mjs): layers from top to
// bottom, containers kept together, few crossings, nothing on top of anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow, layout, positions } from '../index.mjs';
import { exampleFlows, readFlow } from '../../../scripts/flows.mjs';
import { groupRects, rectOf } from '../src/model.mjs';
import { overlaps, contains } from '../src/geom.mjs';
import { layeredLayout } from '../src/layered.mjs';

const draw = (body) => layout(parseFlow(`digraph g { subgraph lines { A B C } edge [lines=A] ${body} }`));
const at = (m) => Object.fromEntries([...m.items.values()].map((n) => [n.id, n]));
const unpinned = (text) => text.replace(/,?\s*\b(pos|legendpos|via)\s*=\s*"[^"]*"/g, '').replace(/\[\s*,/g, '[');

for (const dot of exampleFlows()) {
  test(`${dot} without positions: boxes keep apart, and out of containers they are not in`, () => {
    const m = layout(parseFlow(unpinned(readFlow(dot))));
    const all = [...m.items.values()];
    all.forEach((a, i) => { for (const b of all.slice(i + 1)) assert.ok(!overlaps(rectOf(a, 20), rectOf(b, 20)), `${a.id} and ${b.id}`); });
    const rects = [...groupRects(m)];
    const above = (id) => { const out = []; for (let g = id; g; g = m.groupById.get(g).parent) out.push(g); return out; };
    for (const [id, r] of rects) {
      for (const n of m.nodes) {
        if (above(n.group).includes(id)) assert.ok(contains(r, rectOf(n)), `${n.id} in ${id}`);
        else assert.ok(!overlaps(r, rectOf(n, 20)), `${n.id} is on ${id}`);
      }
      for (const [other, q] of rects) {
        if (id < other && !above(id).includes(other) && !above(other).includes(id)) assert.ok(!overlaps(r, q), `${id} and ${other}`);
      }
    }
  });
}

test('edges run down, and a chain is a straight column', () => {
  const p = at(draw('a -> b -> c -> d'));
  assert.ok(p.a.y < p.b.y && p.b.y < p.c.y && p.c.y < p.d.y);
  assert.deepEqual([p.b.x, p.c.x, p.d.x], [p.a.x, p.a.x, p.a.x]);
});

test('a box is centred over its branches, which lie side by side in the order of the file', () => {
  const p = at(draw('a -> b  a -> c  a -> d'));
  assert.ok(p.b.y === p.c.y && p.c.y === p.d.y && p.b.x < p.c.x && p.c.x < p.d.x);
  assert.ok(Math.abs(p.a.x - p.c.x) <= 1);
});

test('branches are ordered so that their edges do not cross', () => {
  const p = at(draw('a -> b  a -> c  x -> y  b -> n  c -> m  b -> x  m -> z  n -> z'));
  assert.equal(Math.sign(p.b.x - p.c.x), Math.sign(p.n.x - p.m.x));
});

test('a loop is broken where it leads back to what the file begins with', () => {
  const p = at(draw('a -> b -> c -> a  s -> b'));
  assert.ok(p.a.y < p.b.y && p.b.y < p.c.y, 'a on top, though only s has nothing leading to it');
});

test('a long edge passes beside the boxes on its way', () => {
  const m = draw('a -> b -> c -> d  a -> d');
  const [b, c] = ['b', 'c'].map((id) => rectOf(m.items.get(id)));
  const e = m.edges.find((x) => x.from === 'a' && x.to === 'd');
  for (const p of e.path) for (const r of [b, c]) assert.ok(p.x <= r.x0 || p.x >= r.x1 || p.y <= r.y0 || p.y >= r.y1);
});

test('members of a container lie on the side of what they are joined to outside it', () => {
  const p = at(draw(`top -> l  top -> r
    subgraph cluster_l { label="L" l }  subgraph cluster_r { label="R" r }
    subgraph cluster_c { label="C" p; q }  r -> p  l -> q`));
  assert.equal(Math.sign(p.l.x - p.r.x), Math.sign(p.q.x - p.p.x));
});

test('boxes without edges are set out in rows', () => {
  const m = draw('a; b; c; d; e; f; g; h; i');
  const all = [...m.items.values()], count = (k) => new Set(all.map((n) => n[k])).size;
  assert.ok(count('y') >= 2 && count('x') >= 3, `${count('x')} x ${count('y')}`);
});

test('pinned boxes stay, and the others go where the layout has them among these', () => {
  const p = at(draw('a [pos="1000,1000"]  c [pos="1000,1800"]  a -> b -> c'));
  assert.deepEqual([p.a.x, p.a.y, p.c.x, p.c.y], [1000, 1000, 1000, 1800]);
  assert.ok(p.b.y > 1000 && p.b.y < 1800, `b at ${p.b.x}, ${p.b.y}`);
});

test('placement is deterministic', () => {
  const text = unpinned(readFlow('examples/postal.dot'));
  assert.deepEqual(positions(layout(parseFlow(text))), positions(layout(parseFlow(text))));
});

test('empty containers, and edges between a container and what is in it, are left out', () => {
  const at = layeredLayout({
    items: [{ id: 'a', w: 100, h: 50, group: 'g' }, { id: 'b', w: 100, h: 50, group: null }],
    groups: [{ id: 'g', parent: null }, { id: 'empty', parent: 'g' }],
    links: [{ from: 'a', to: 'g' }, { from: 'empty', to: 'b' }, { from: 'g', to: 'b', lines: 2 }],
    pad: { item: 60, group: 30 }, gap: { item: 128, group: 88 }, pitch: 9,
  });
  assert.deepEqual([...at.keys()], ['a', 'b']);
  assert.ok(at.get('a').y + 25 + 60 + 88 <= at.get('b').y - 25);
  assert.deepEqual(layeredLayout({ items: [], groups: [], links: [], pad: {}, gap: {}, pitch: 9 }), new Map());
});

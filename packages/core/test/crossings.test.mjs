// Where two lines cross, as drawn, one lies on top of the other all across, and a line that crosses
// a bundle lies over all of it or under all of it: the segs a line is handed out to (src/bundle.mjs)
// are drawn one after the other, so a line that changed segs in the middle of a crossing would
// seem to be cut off there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow, layout } from '../index.mjs';
import { exampleFlows, readFlow } from '../../../scripts/flows.mjs';
import { STYLE } from '../src/model.mjs';

// The points of an SVG path of M, L and A commands, one list for each M, arcs as short pieces.
function flatten(d) {
  const out = [];
  let at = null;
  for (const [, cmd, args] of d.matchAll(/([MLA])([^MLA]*)/g)) {
    const n = args.trim().split(/[\s,]+/).map(Number);
    const p = { x: n.at(-2), y: n.at(-1) };
    if (cmd === 'M') out.push([]);
    const dx = at && p.x - at.x, dy = at && p.y - at.y, L = Math.hypot(dx, dy);
    if (cmd === 'A' && L > 1e-6) {
      const r = Math.max(n[0], L / 2), side = n[4] ? 1 : -1, h = side * Math.sqrt(r * r - L * L / 4);
      const c = { x: (at.x + p.x) / 2 - h * dy / L, y: (at.y + p.y) / 2 + h * dx / L };
      const from = Math.atan2(at.y - c.y, at.x - c.x), by = side * 2 * Math.asin(L / 2 / r);
      for (let k = 1; k < 10; k++) out.at(-1).push({ x: c.x + r * Math.cos(from + by * k / 10), y: c.y + r * Math.sin(from + by * k / 10) });
    }
    out.at(-1).push(at = p);
  }
  return out;
}

const CELL = 40;
// The crossings of a drawn model: [{ p, q, X, over, under }], two lines, where they cross, and on how
// many px there p lies over q, and under it.
function crossings(m) {
  const pieces = m.net.segs.flatMap((sg, z) => sg.strands.flatMap((s) => (s.d ? flatten(s.d) : []).flatMap((pts) => pts.slice(1).map((b, i) => {
    const a = pts[i], l = Math.hypot(b.x - a.x, b.y - a.y);
    return { line: s.line.id, z, a, b, l, u: { x: (b.x - a.x) / l, y: (b.y - a.y) / l } };
  })))).filter((p) => p.l > 1e-6);
  const grid = new Map();
  for (const p of pieces) {
    const cells = (a, b) => [Math.floor((Math.min(a, b) - STYLE.lineWidth) / CELL), Math.floor((Math.max(a, b) + STYLE.lineWidth) / CELL)];
    const [x0, x1] = cells(p.a.x, p.b.x), [y0, y1] = cells(p.a.y, p.b.y);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) grid.set(`${x},${y}`, [...grid.get(`${x},${y}`) ?? [], p]);
  }
  // the seg drawn last that `line` covers (x, y) in, but for the very edge of the line; -1: none
  const top = (x, y, line) => Math.max(-1, ...(grid.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? []).filter((p) => {
    const t = (x - p.a.x) * p.u.x + (y - p.a.y) * p.u.y;
    return p.line === line && t > -0.3 && t < p.l + 0.3 && Math.abs((x - p.a.x) * p.u.y - (y - p.a.y) * p.u.x) < STYLE.lineWidth / 2 - 1.3;
  }).map((p) => p.z));
  const inBox = (x, y) => [...m.items.values()].some((n) => Math.abs(x - n.x) <= n.w / 2 && Math.abs(y - n.y) <= n.h / 2);
  const out = new Map();
  for (const list of grid.values()) {
    list.forEach((p, i) => list.slice(i + 1).forEach((q) => {
      const sin = p.u.x * q.u.y - p.u.y * q.u.x;
      if (p.line === q.line || Math.abs(sin) < 0.2) return;
      const t = ((q.a.x - p.a.x) * q.u.y - (q.a.y - p.a.y) * q.u.x) / sin, s = ((q.a.x - p.a.x) * p.u.y - (q.a.y - p.a.y) * p.u.x) / sin;
      if (t < 0 || t > p.l || s < 0 || s > q.l) return;
      const X = { x: p.a.x + p.u.x * t, y: p.a.y + p.u.y * t };
      const key = [p.line, q.line, Math.round(X.x), Math.round(X.y)].join(' ');
      if (out.has(key) || inBox(X.x, X.y)) return;
      let over = 0, under = 0;
      for (let x = X.x - 12; x <= X.x + 12; x++) {
        for (let y = X.y - 12; y <= X.y + 12; y++) {
          const [a, b] = [top(x, y, p.line), top(x, y, q.line)];
          if (a >= 0 && b >= 0 && a !== b && !inBox(x, y)) { if (a > b) over++; else under++; }
        }
      }
      out.set(key, { p: p.line, q: q.line, X, over, under });
    }));
  }
  return [...out.values()];
}

const SETTINGS = {
  'right angles': { splines: 'ortho' },
  zurich: { splines: 'octilinear' },
  tokyo: { splines: 'octilinear', pull: 50, exits: 'octilinear' },
  'octilinear exits': { splines: 'octilinear', exits: 'octilinear' },
};
for (const dot of exampleFlows()) {
  for (const [name, options] of Object.entries(SETTINGS)) {
    const m = layout(parseFlow(readFlow(dot)), options), all = crossings(m);
    const at = ({ x, y }) => `${x.toFixed(0)},${y.toFixed(0)}`;

    test(`${dot} (${name}): where two lines cross, one is on top all across`, () => {
      assert.deepEqual(all.filter((c) => Math.min(c.over, c.under) > 3).map((c) => `${c.p} and ${c.q} at ${at(c.X)}`), []);
    });

    test(`${dot} (${name}): a line crosses the lines of a bundle all over them, or all under`, () => {
      // each crossing from both sides: `line` lies over `other`, or under it
      const sides = all.filter((c) => c.over !== c.under)
        .flatMap(({ p, q, X, over, under }) => [{ line: p, other: q, X, on: over > under }, { line: q, other: p, X, on: under > over }]);
      const bundles = m.edges.map((e) => new Set(e.lines.map((l) => l.id)));
      const mixed = [];
      for (const [line, list] of Map.groupBy(sides, (c) => c.line)) {
        list.forEach((c, i) => list.slice(i + 1).forEach((d) => {
          if (c.on === d.on || c.other === d.other || Math.hypot(c.X.x - d.X.x, c.X.y - d.X.y) > 8 * STYLE.linePitch) return;
          if (bundles.some((b) => b.has(c.other) && b.has(d.other) && !b.has(line))) mixed.push(`${line} over one of ${c.other} and ${d.other} only, at ${at(c.X)}`);
        }));
      }
      assert.deepEqual(mixed, []);
    });
  }
}

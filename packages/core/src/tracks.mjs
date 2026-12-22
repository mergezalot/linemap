// Where each line runs in the corridors of the network (net.mjs). The unit is the run: a stretch
// of corridor in one straight line, from where its first line turns into it to where its last one
// turns out, however many lines join and leave on the way. A line keeps one track of a run for as
// long as it is on it, so what goes straight on is drawn dead straight, and lines only bend where
// their route does. bundle.mjs draws a line by joining its tracks from run to run.
//
//   run      { id, p, u, n, legs, items, shift }: the line through p along u, n the left of u.
//            A place on it is t (along u) and an offset (along n).
//   item     a line on a run: { id, run, line, lo, hi, uses, track }, from t = lo to hi. `uses`: the
//            edges it runs there for. Its offset is shift - track * pitch (tracks count to the right).
//   visit    an edge on a run: { run, dir, t0, t1, legs, items }, dir 1 if it travels along u, else
//            -1, entering at t0 and leaving at t1. Each edge gets `visits`, from its start to its end.
//
// Order. Two lines on one run are followed both ways to where they part: the one that turns off
// left belongs on the left. That keeps the lines that belong together side by side, from the box
// they leave to where they part, and nothing crosses that need not. If the two ends disagree, the
// lines must cross once: they keep their order all along the stretch they share, and the one that
// turns off crosses the other there. A crossing hidden under a box does not count; lines that
// run from box to box together take the order they have beyond the boxes (order.mjs).
import { STYLE, rectOf, obstacles } from './model.mjs';
import { sub, unit, len } from './geom.mjs';
import { outline } from './route.mjs';

const EPS = 0.05;
const P = STYLE.linePitch;
const CROSS = 1;       // two lines crossing where one turns off
const SWAP = 3;        // two lines changing places while they run together
const HABIT = 0.01;    // lines that run together all the way, in another order than beyond the boxes
const SPLIT = 0.05;    // a line between two that run on side by side without it, which leaves a gap
const PASSES = 12;
const GAP = 8;         // px between the lines of two runs side by side
const PAD = 5;         // px between a line and a box it passes
const SIDE = 10;       // px between a line and the corner of the box side it ends at

export function tracks(model, order) {
  const runs = findRuns(model);
  arrange(model, runs, order);
  for (const r of runs) pack(r);
  // (without junctions every bundle is centred on its route, which the router keeps clear)
  for (const r of runs) r.shift = centred(r);
  if (model.net.nodes.size) settle(model, runs);
  model.net.runs = runs;
  return runs;
}

export const offsetOf = (item) => item.run.shift - item.track * P;

// ---------- runs ----------

function findRuns(model) {
  const { segs } = model.net;
  const legs = [];
  for (const seg of segs) {
    seg.legs = [];
    for (let k = 1; k < seg.path.length; k++) {
      const a = seg.path[k - 1], b = seg.path[k];
      if (len(sub(b, a)) < 0.01) continue;
      const leg = { seg, a, b, u: unit(sub(b, a)), up: null };
      seg.legs.push(leg);
      legs.push(leg);
    }
  }
  const root = (l) => { while (l.up) l = l.up; return l; };
  // the legs an edge travels, and whether from a to b
  const trip = (e) => e.route.flatMap(({ seg, forward }) => (forward ? seg.legs : seg.legs.slice().reverse()).map((leg) => ({ leg, s: forward ? 1 : -1 })));
  const trips = new Map(model.edges.map((e) => [e, trip(e)]));
  for (const list of trips.values()) {
    for (let k = 1; k < list.length; k++) {
      const x = list[k - 1], y = list[k];
      if ((x.leg.u.x * y.leg.u.x + x.leg.u.y * y.leg.u.y) * x.s * y.s < 0.9999) continue; // a bend
      const [a, b] = [root(x.leg), root(y.leg)];
      if (a !== b) b.up = a;
    }
  }
  const runs = [];
  const runOf = new Map();
  for (const leg of legs) {
    const top = root(leg);
    if (!runOf.has(top)) {
      const run = { id: runs.length, p: leg.a, u: leg.u, n: { x: leg.u.y, y: -leg.u.x }, legs: [], items: [] };
      runOf.set(top, run);
      runs.push(run);
    }
    const run = runOf.get(top);
    leg.run = run;
    leg.ta = along(run, leg.a);
    leg.tb = along(run, leg.b);
    run.legs.push(leg);
  }
  for (const e of model.edges) {
    e.visits = [];
    for (const { leg, s } of trips.get(e)) {
      const [t0, t1] = s > 0 ? [leg.ta, leg.tb] : [leg.tb, leg.ta];
      const last = e.visits[e.visits.length - 1];
      if (last?.run === leg.run) { last.t1 = t1; last.legs.push(leg); continue; }
      e.visits.push({ e, k: e.visits.length, run: leg.run, dir: Math.sign(t1 - t0), t0, t1, legs: [leg], items: new Map() });
    }
  }
  // the lines on each run: one item for all the edges a line runs there for, where they overlap and
  // it travels the same way (a line that comes to a box and leaves it again the way it came has two)
  let id = 0;
  const on = new Map(runs.map((r) => [r, new Map()]));
  for (const e of model.edges) {
    for (const v of e.visits) {
      for (const line of e.lines) {
        const byLine = on.get(v.run);
        const key = `${v.dir} ${line.id}`;
        if (!byLine.has(key)) byLine.set(key, []);
        byLine.get(key).push({ line, v, lo: Math.min(v.t0, v.t1), hi: Math.max(v.t0, v.t1) });
      }
    }
  }
  for (const [run, byLine] of on) {
    for (const uses of byLine.values()) {
      const { line } = uses[0];
      uses.sort((a, b) => a.lo - b.lo);
      let item = null;
      for (const use of uses) {
        if (!item || use.lo > item.hi - EPS) run.items.push(item = { id: id++, run, line, lo: use.lo, hi: use.hi, uses: [] });
        item.hi = Math.max(item.hi, use.hi);
        item.uses.push(use);
        use.v.items.set(line, item);
      }
    }
    run.items.sort((a, b) => a.line.index - b.line.index || a.lo - b.lo);
  }
  return runs;
}

export const along = (run, p) => (p.x - run.p.x) * run.u.x + (p.y - run.p.y) * run.u.y;
const overlap = (a, b) => Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo);

// ---------- order ----------

// Edges visiting one run (a, b), followed the way `way` (1: along u) to where one leaves it:
// `left`, 1 if a belongs on the left (of u), -1 if on the right; or the visits of the run both go
// on to, and whether left stays left there; or null, where both end at a box.
function part(a, b, way) {
  const exit = (v) => {
    const ahead = v.dir === way;
    const next = v.e.visits[v.k + (ahead ? 1 : -1)];
    const dir = next && (ahead ? next.dir : -next.dir);
    return { t: (ahead ? v.t1 : v.t0) * way, next, dir };
  };
  // how far left it turns, of the way it is followed (-pi to pi)
  const turn = ({ next, dir }) => {
    const { u, n } = a.run, w = next.run.u;
    return Math.atan2((w.x * n.x + w.y * n.y) * dir * way, (w.x * u.x + w.y * u.y) * dir * way);
  };
  const p = exit(a), q = exit(b);
  if (Math.abs(p.t - q.t) < EPS) {
    if (!p.next || !q.next) return null;
    if (p.next.run === q.next.run && p.dir === q.dir) return { a: p.next, b: q.next, same: way * p.dir };
    return { left: Math.sign(turn(p) - turn(q)) * way };
  }
  const first = p.t < q.t ? p : q;
  if (!first.next) return null;
  return { left: Math.sign(turn(first)) * (first === p ? 1 : -1) * way };
}

// Orders the items of every run (run.items, from the left).
function arrange(model, runs, order) {
  // Every two lines that run side by side, by run: what they want there (`left`, for each end of the
  // run they part at), and the pairs they go on as in the next runs.
  const pairs = new Map(); // "id id" -> { a, b, wants: [1 or -1], links: [{ pair, same }] }, a.id < b.id
  const keyOf = (a, b) => (a.id < b.id ? `${a.id} ${b.id}` : `${b.id} ${a.id}`);
  for (const run of runs) {
    for (let i = 0; i < run.items.length; i++) {
      for (let k = i + 1; k < run.items.length; k++) {
        let [a, b] = [run.items[i], run.items[k]];
        if (overlap(a, b) < EPS) continue;
        if (a.id > b.id) [a, b] = [b, a];
        pairs.set(keyOf(a, b), { a, b, wants: [], links: [], habit: 0 });
      }
    }
  }
  for (const pr of pairs.values()) {
    const seen = new Set();
    for (const x of pr.a.uses) {
      for (const y of pr.b.uses) {
        if (overlap(x, y) < EPS) continue;
        for (const way of [1, -1]) {
          const r = part(x.v, y.v, way);
          if (!r) continue;
          if (r.left !== undefined) {
            const key = `${way} ${r.left}`;
            if (r.left && !seen.has(key)) { seen.add(key); pr.wants.push(r.left); }
            continue;
          }
          const [a, b] = [r.a.items.get(pr.a.line), r.b.items.get(pr.b.line)];
          const next = pairs.get(keyOf(a, b));
          if (!next || seen.has(next)) continue;
          seen.add(next);
          pr.links.push({ pair: next, same: a.id < b.id ? r.same : -r.same });
        }
        if (!pr.habit) pr.habit = habit(x.v, y.v, pr.a.line, pr.b.line, order);
      }
    }
  }
  // Stretches: pairs linked from run to run, which should keep one order all along. `rel`: how
  // the pair's order there goes with the stretch's.
  const stretches = [];
  const of = new Map(runs.map((r) => [r, new Set()]));
  for (const first of pairs.values()) {
    if (first.stretch) continue;
    const st = { pairs: [], links: [], way: 1 };
    first.rel = 1;
    first.stretch = st;
    const todo = [first];
    while (todo.length) {
      const pr = todo.pop();
      st.pairs.push(pr);
      of.get(pr.a.run).add(st);
      for (const { pair, same } of pr.links) {
        if (!pair.stretch) { pair.stretch = st; pair.rel = pr.rel * same; todo.push(pair); }
        st.links.push([pr, pair, same]);
      }
    }
    const votes = st.pairs.reduce((s, pr) => s + pr.rel * pr.wants.reduce((x, w) => x + w, 0), 0);
    st.way = Math.sign(votes) || Math.sign(st.pairs.reduce((s, pr) => s + pr.rel * pr.habit, 0)) || first.rel;
    st.free = !st.pairs.some((pr) => pr.wants.length);
    stretches.push(st);
  }

  // The first order: each line in turn goes as far left as it wants.
  for (const run of runs) {
    const out = [];
    const left = (a, b) => {
      const pr = pairs.get(keyOf(a, b));
      return pr ? pr.stretch.way * pr.rel * (pr.a === a ? 1 : -1) : 0;
    };
    for (const it of run.items) {
      let k = out.length;
      for (let j = out.length - 1; j >= 0; j--) {
        const s = left(it, out[j]);
        if (s > 0) k = j;
        else if (s < 0) break;
      }
      out.splice(k, 0, it);
    }
    run.items = out;
  }

  // Then, where a stretch still has a crossing it need not have, swap its two lines all along it.
  const holds = (pr) => (pr.a.run.items.indexOf(pr.a) < pr.a.run.items.indexOf(pr.b) ? 1 : -1);
  const cost = (st) => {
    let c = 0;
    for (const pr of st.pairs) {
      const h = holds(pr);
      for (const w of pr.wants) if (w !== h) c += CROSS;
      if (st.free && pr.habit && pr.habit !== h) c += HABIT;
    }
    for (const [p, q, same] of st.links) if (holds(p) * same !== holds(q)) c += SWAP / 2; // (counted from both sides)
    return c;
  };
  const total = (list) => { let c = 0; for (const st of list) c += cost(st); return c; };
  // the lines of a run that open a gap between two others
  const splits = (run) => {
    const { items } = run;
    let n = 0;
    for (let i = 1; i < items.length - 1; i++) {
      const b = items[i];
      const apart = (list) => list.reduce((s, x) => {
        if (overlap(x, b) < EPS) return s;
        return { lo: Math.min(s.lo, x.lo), hi: Math.max(s.hi, x.hi) };
      }, { lo: Infinity, hi: -Infinity });
      const l = apart(items.slice(0, i)), r = apart(items.slice(i + 1));
      if (overlap(l, r) > 0 && (Math.max(l.lo, r.lo) < b.lo - P || Math.min(l.hi, r.hi) > b.hi + P)) n++;
    }
    return n * SPLIT;
  };
  for (let pass = 0; pass < PASSES; pass++) {
    let better = false;
    for (const st of stretches) {
      const now = cost(st);
      if (now < HABIT / 2) continue;
      const touched = [...new Set(st.pairs.map((pr) => pr.a.run))];
      const around = new Set(touched.flatMap((r) => [...of.get(r)]));
      const before = new Map(touched.map((r) => [r, r.items]));
      const start = total(around);
      let best = { c: start - 1e-6, items: null };
      for (const way of [1, -1]) {
        for (const mover of [0, 1]) {
          for (const r of touched) r.items = before.get(r);
          for (const pr of st.pairs) {
            const { a, b } = pr;
            if (holds(pr) === way * pr.rel) continue;
            // the line that moves goes just past the other one
            const m = (pr.a.line.index < pr.b.line.index) === (mover === 0) ? a : b, o = m === a ? b : a;
            const right = a.run.items.indexOf(m) < a.run.items.indexOf(o);
            const items = a.run.items.filter((x) => x !== m);
            items.splice(items.indexOf(o) + (right ? 1 : 0), 0, m);
            a.run.items = items;
          }
          const c = total(around);
          if (c < best.c) best = { c, items: touched.map((r) => [r, r.items]) };
        }
      }
      for (const r of touched) r.items = before.get(r);
      if (best.items) { for (const [r, items] of best.items) r.items = items; better = true; }
    }
    // and any one line to wherever in its run that crosses, or opens, less
    for (const run of runs) {
      if (run.items.length < 3) continue;
      const here = of.get(run);
      let now = total(here) + splits(run);
      if (now < HABIT / 2) continue;
      for (const it of [...run.items]) {
        const items = run.items, rest = items.filter((x) => x !== it);
        let best = null;
        for (let k = 0; k <= rest.length; k++) {
          run.items = [...rest.slice(0, k), it, ...rest.slice(k)];
          const c = total(here) + splits(run);
          if (c < now - 1e-6) { now = c; best = run.items; }
        }
        run.items = best ?? items;
        if (best) better = true;
      }
    }
    if (!better) break;
  }
}

// The order lines l and m have by order.mjs on the first seg edges v.e and w.e share: 1 if l is on
// the left of the run they visit.
function habit(v, w, l, m, order) {
  const at = v.e.route.find((r) => w.e.route.some((s) => s.seg === r.seg));
  const lanes = at && order.get(at.seg);
  if (!lanes) return 0;
  return Math.sign(lanes.indexOf(m) - lanes.indexOf(l)) * (at.forward ? 1 : -1) * v.dir;
}

// ---------- tracks ----------

// Gives each item of a run its track, in their order: lines side by side are one track apart, or
// more only where one between them has left. As few gaps as can be, longer stretches first.
function pack(run) {
  const { items } = run;
  const after = items.map(() => []), before = items.map(() => []); // what must be right (left) of each
  for (let i = 0; i < items.length; i++) {
    items[i].track = 0;
    for (let k = 0; k < i; k++) {
      if (overlap(items[i], items[k]) < EPS) continue;
      items[i].track = Math.max(items[i].track, items[k].track + 1);
      after[k].push(i); before[i].push(k);
    }
  }
  if (items.length < 3) return;
  // how long two items are neighbours: nothing runs between them
  const cuts = [...new Set(items.flatMap((it) => [it.lo, it.hi]))].sort((a, b) => a - b);
  const pull = items.map(() => new Map());
  for (let c = 1; c < cuts.length; c++) {
    const w = cuts[c] - cuts[c - 1], mid = (cuts[c] + cuts[c - 1]) / 2;
    if (w < EPS) continue;
    let last = -1;
    items.forEach((it, i) => {
      if (it.lo > mid || it.hi < mid) return;
      if (last >= 0) { pull[i].set(last, (pull[i].get(last) ?? 0) + w); pull[last].set(i, (pull[last].get(i) ?? 0) + w); }
      last = i;
    });
  }
  // move an item, with all it pushes along, wherever that closes more gap than it opens
  for (let pass = 0; pass < 4 * items.length; pass++) {
    let better = false;
    for (let i = 0; i < items.length; i++) {
      for (const by of [1, -1]) {
        const set = new Set([i]), todo = [i];
        while (todo.length) {
          const x = todo.pop();
          for (const y of (by > 0 ? after : before)[x]) {
            if (!set.has(y) && Math.abs(items[y].track - items[x].track) === 1) { set.add(y); todo.push(y); }
          }
        }
        let gain = 0;
        for (const x of set) {
          for (const [y, w] of pull[x]) {
            if (set.has(y)) continue;
            gain += w * (Math.abs(items[x].track - items[y].track) - Math.abs(items[x].track + by - items[y].track));
          }
        }
        if (gain > EPS) { for (const x of set) items[x].track += by; better = true; }
      }
    }
    if (!better) break;
  }
}

// The shift that centres the lines of a run on its corridor, over its length.
function centred(run) {
  const cuts = [...new Set(run.items.flatMap((it) => [it.lo, it.hi]))].sort((a, b) => a - b);
  let sum = 0, all = 0;
  for (let c = 1; c < cuts.length; c++) {
    const w = cuts[c] - cuts[c - 1], mid = (cuts[c] + cuts[c - 1]) / 2;
    const here = run.items.filter((it) => it.lo < mid && it.hi > mid).map((it) => it.track);
    if (!here.length) continue;
    sum += w * (Math.min(...here) + Math.max(...here)) / 2;
    all += w;
  }
  return all ? (sum / all) * P : 0;
}

// ---------- shifts ----------

// A run whose lines join and leave cannot be centred everywhere, so each is moved sideways, as
// little as can be, to where it keeps clear of boxes and of the runs beside it, and ends within the
// sides of its boxes. Runs move only across themselves, so each direction is settled on its own.
function settle(model, runs) {
  const boxes = obstacles(model);
  const offs = (items) => { const o = items.map((it) => -it.track * P); return [Math.min(...o), Math.max(...o)]; };
  const limits = []; // { r, lo, hi }: bounds of a run's shift
  for (const r of runs) {
    r.length = Math.max(...r.items.map((it) => it.hi)) - Math.min(...r.items.map((it) => it.lo));
    // ends at boxes, by box
    const ends = new Map();
    for (const it of r.items) {
      for (const { v } of it.uses) {
        for (const [t, k, id] of [[v.t0, v.k === 0, v.e.from], [v.t1, v.k === v.e.visits.length - 1, v.e.to]]) {
          if (!k) continue;
          const key = `${id} ${Math.round(t)}`;
          if (!ends.has(key)) ends.set(key, { id, t, items: new Set() });
          ends.get(key).items.add(it);
        }
      }
    }
    for (const { id, items } of ends.values()) {
      const [o0, o1] = offs([...items]);
      const n = model.items.get(id);
      const straight = Math.abs(r.u.x) < 1e-6 || Math.abs(r.u.y) < 1e-6;
      if (!n) continue;
      if (n.shape === 'diamond' || !straight) { limits.push({ r, lo: -(o0 + o1) / 2, hi: -(o0 + o1) / 2, end: true }); continue; }
      const b = rectOf(n);
      const base = r.p.x * r.n.x + r.p.y * r.n.y;
      const c = [b.x0 * r.n.x + b.y0 * r.n.y, b.x1 * r.n.x + b.y1 * r.n.y].map((x) => x - base).sort((x, y) => x - y);
      let lo = c[0] + SIDE + P / 2 - o0, hi = c[1] - SIDE - P / 2 - o1;
      if (lo > hi) lo = hi = (lo + hi) / 2; // wider than the side
      limits.push({ r, lo, hi, end: true });
    }
    // (a run straight from box to box may be too wide to end within the sides of both: then it
    // sticks out as little as can be of either)
    const mine = limits.filter((l) => l.r === r);
    const lo = Math.max(...mine.map((l) => l.lo)), hi = Math.min(...mine.map((l) => l.hi));
    if (lo > hi) for (const l of mine) l.lo = l.hi = (lo + hi) / 2;
    // boxes it passes
    for (const n of boxes) {
      const poly = outline(n).map((q) => ({ t: along(r, q), o: (q.x - r.p.x) * r.n.x + (q.y - r.p.y) * r.n.y }));
      const [t0, t1] = [Math.min(...poly.map((q) => q.t)), Math.max(...poly.map((q) => q.t))];
      const beside = r.items.filter((it) => it.hi > t0 + 1 && it.lo < t1 - 1);
      if (!beside.length) continue;
      const cut = clipTo(poly, Math.min(...beside.map((it) => it.lo)), Math.max(...beside.map((it) => it.hi)));
      if (cut.length < 2) continue;
      const [p0, p1] = [Math.min(...cut.map((q) => q.o)), Math.max(...cut.map((q) => q.o))];
      const [o0, o1] = offs(beside);
      if (p0 >= 0) limits.push({ r, lo: -Infinity, hi: p0 - PAD - P / 2 - o1 });
      else if (p1 <= 0) limits.push({ r, lo: p1 + PAD + P / 2 - o0, hi: Infinity });
    }
  }
  // runs side by side: b keeps `d` more than a, in the direction of the axis' normal
  const apart = [];
  const axis = (r) => { const a = Math.round(Math.atan2(r.u.y, r.u.x) / (Math.PI / 4)); return ((a % 4) + 4) % 4; };
  for (const list of Map.groupBy(runs, axis).values()) {
    const N = list[0].n;
    const rows = list.map((r) => {
      const s = Math.sign(r.n.x * N.x + r.n.y * N.y); // r's left is the axis' left?
      const t = (x) => (r.p.x * list[0].u.x + r.p.y * list[0].u.y) + s * x;
      const base = r.p.x * N.x + r.p.y * N.y;
      const items = r.items.map((it) => ({ lo: Math.min(t(it.lo), t(it.hi)), hi: Math.max(t(it.lo), t(it.hi)), o: base - s * it.track * P }));
      return { r, s, base, items, lo: Math.min(...items.map((i) => i.lo)), hi: Math.max(...items.map((i) => i.hi)) };
    }).sort((a, b) => a.base - b.base);
    for (let i = 0; i < rows.length; i++) {
      for (let k = i + 1; k < rows.length; k++) {
        const [a, b] = [rows[i], rows[k]];
        if (b.base - a.base > 400) break;
        if (Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) < 2 * P) continue;
        let d = -Infinity;
        for (const x of a.items) for (const y of b.items) if (overlap(x, y) > 2 * P) d = Math.max(d, x.o - y.o + P + GAP);
        if (d > -Infinity && b.base - a.base > 0.5) apart.push({ a, b, d });
      }
    }
  }
  // Move what is too close apart, each run the less the longer it is, until all of it fits. Box
  // sides have the last word. Where there is no room for that, the runs still too close do without
  // the gap between them: then their lines at least lie side by side.
  const short = ({ a, b, d }) => d - (b.s * b.r.shift - a.s * a.r.shift);
  for (const last of [false, true]) {
    for (let round = 0; round < 200; round++) {
      let moved = 0;
      for (const pair of apart) {
        const { a, b } = pair, by = short(pair);
        if (by < 0.01) continue;
        const w = b.r.length / (a.r.length + b.r.length);
        a.r.shift -= a.s * by * w;
        b.r.shift += b.s * by * (1 - w);
        moved = Math.max(moved, by);
      }
      for (const { r, lo, hi, end } of limits) if (!end) r.shift = Math.min(hi, Math.max(lo, r.shift));
      for (const { r, lo, hi, end } of limits) if (end) r.shift = Math.min(hi, Math.max(lo, r.shift));
      if (moved < 0.01) break;
    }
    const tight = apart.filter((p) => short(p) > 0.1);
    if (last || !tight.length) break;
    for (const p of tight) p.d -= GAP;
  }
}

// The part of a polygon ({ t, o } points) between t0 and t1.
function clipTo(poly, t0, t1) {
  const half = (pts, inside, at) => {
    const out = [];
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length];
      if (inside(p)) out.push(p);
      if (inside(p) !== inside(q)) out.push({ t: at, o: p.o + ((q.o - p.o) * (at - p.t)) / (q.t - p.t) });
    });
    return out;
  };
  return half(half(poly, (p) => p.t >= t0, t0), (p) => p.t <= t1, t1);
}

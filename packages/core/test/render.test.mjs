// The whole pipeline, DOT text to SVG: it runs, its output is well-formed, and nothing from the DOT
// file reaches the SVG unescaped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow, layout, render, positions, THEME_NAMES } from '../index.mjs';
import { textWidth } from '../src/model.mjs';
import { badgeAt, nodeBadgeAt, BADGE } from '../src/badges.mjs';
import { readFlow } from '../../../scripts/flows.mjs';

const draw = (dot, opts) => render(layout(parseFlow(dot)), opts);

// A small well-formedness pass: tags balance, attributes are name="value" with no raw < or " in
// the value, and text between tags uses only the XML entities.
function assertWellFormed(svg) {
  const stack = [];
  const TAG = /<(\/?)([\w:-]+)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/y;
  let i = 0;
  while (i < svg.length) {
    const lt = svg.indexOf('<', i);
    const text = svg.slice(i, lt < 0 ? svg.length : lt);
    for (const m of text.matchAll(/&[^;\s]*;?/g)) {
      assert.match(m[0], /^&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);$/i, `bad entity ${m[0]} at ${i}`);
    }
    if (lt < 0) break;
    TAG.lastIndex = lt;
    const m = TAG.exec(svg);
    assert.ok(m, `malformed tag at ${lt}: ${svg.slice(lt, lt + 80)}`);
    const [, close, name, , self] = m;
    if (close) assert.equal(stack.pop(), name, `</${name}> at ${lt} closes the wrong element`);
    else if (!self) stack.push(name);
    i = TAG.lastIndex;
  }
  assert.deepEqual(stack, [], 'unclosed elements');
}

test('the README sample parses, lays out and renders', () => {
  const readme = readFlow('README.md');
  const dot = /```dot\n([\s\S]*?)```/.exec(readme)[1];
  const svg = draw(dot);
  assert.match(svg, /^<svg /);
  assertWellFormed(svg);
  for (const id of ['sender', 'desk', 'check', 'done', 'hint']) assert.match(svg, new RegExp(`id="${id}"`));
});

test('labels, ids and classes from the DOT file come out escaped', () => {
  const evil = 'x\\"<>&y';
  const svg = draw(`digraph g {
    subgraph lines { "${evil}" [label="${evil}"] }
    subgraph "cluster_${evil}" { label="${evil}"; class="${evil}"
      "${evil}" [label="${evil}", class="${evil}", URL="a.html?q=${evil}"] }
    b [shape=person, label="${evil}"]; c [through=true, label="${evil}"]
    n [shape=note, label="${evil}"]; n -> b
    "${evil}" -> b -> c [lines="${evil}", label="${evil}"]
  }`);
  assertWellFormed(svg);
  assert.doesNotMatch(svg, /x"<>&y/, 'raw input in the output');
  assert.match(svg, /x&quot;&lt;&gt;&amp;y/);
});

test('the css option cannot end the style element', () => {
  assert.throws(() => draw('digraph g { a }', { css: 'a{}</style><script>x</script>' }), /css: must not contain "<\/style"/);
  assert.match(draw('digraph g { a }', { css: '.lm-bg{fill:#000}' }), /\.lm-bg\{fill:#000\}/);
});

test('layout twice on one model throws', () => {
  const m = layout(parseFlow('digraph g { a }'));
  assert.throws(() => layout(m), /already laid out/);
});

test('hiddenLines and fixed keep every position', () => {
  const dot = readFlow('examples/webshop.dot');
  const first = layout(parseFlow(dot));
  const at = (m) => Object.fromEntries([...m.items.values()].map((n) => [n.id, [n.x, n.y]]));
  const hidden = layout(parseFlow(dot), { hiddenLines: new Set([first.lines[0].id]) });
  assert.deepEqual(at(hidden), at(first));
  assert.ok(hidden.edges.every((e) => e.lines.every((l) => l.id !== first.lines[0].id)));
  const fixed = new Map(positions(first).map(({ id, x, y }) => [id, { x, y }]));
  assert.deepEqual(at(layout(parseFlow(dot), { fixed })), at(first));
});

test('every theme renders', () => {
  const dot = readFlow('docs/pipeline.dot');
  for (const theme of THEME_NAMES) {
    const svg = draw(dot, { theme });
    assert.match(svg, new RegExp(`data-theme="${theme}"`), theme);
    assertWellFormed(svg);
  }
});

// Note badges in an SVG drawn with noteIcons: the square of each and the node it is on.
const badgesOf = (svg) => [...svg.matchAll(/<g class="note lm-note-folded[^>]*?(?: data-attach="([^"]+)")?><g class="lm-note-icon"><path d="M[\d.-]+,[\d.-]+ Q([\d.-]+),([\d.-]+) /g)]
  .map(([, id, x, y]) => ({ id, x0: +x, y0: +y, x1: +x + 22, y1: +y + 22 }));
const overlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

test('notes: hide lays the map out without them; noteIcons puts badges on their nodes', () => {
  const dot = readFlow('examples/webshop.dot');
  const shownModel = layout(parseFlow(dot));
  const model = layout(parseFlow(dot), { notes: 'hide' });
  const count = (svg, re) => (svg.match(re) ?? []).length;
  assert.equal(model.notes.length, 0);
  assert.equal(model.noteLinks.length, 0);
  assert.equal(model.hiddenNotes.length, shownModel.notes.length);
  assert.ok(model.hiddenNotes.every((n) => !model.items.has(n.id)));
  const inRect = (p, r) => p.x > r.x0 && p.x < r.x1 && p.y > r.y0 && p.y < r.y1;
  const through = (e, r) => e.path.slice(1).some((b, i) => {
    const a = e.path[i];
    return Array.from({ length: 19 }, (_, k) => (k + 1) / 20).some((t) => inRect({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, r));
  });
  // the notes' room is free: in the postal example, lines now run where notes were
  const postal = readFlow('examples/postal.dot');
  const [withNotes, without] = [layout(parseFlow(postal)), layout(parseFlow(postal), { notes: 'hide' })];
  const noteRects = withNotes.notes.map((n) => ({ x0: n.x - n.w / 2, y0: n.y - n.h / 2, x1: n.x + n.w / 2, y1: n.y + n.h / 2 }));
  assert.ok(without.edges.some((e) => noteRects.some((r) => through(e, r))), 'no line uses the room of a note');
  assert.ok(!withNotes.edges.some((e) => noteRects.some((r) => through(e, r))));

  const hidden = render(model);
  assertWellFormed(hidden);
  assert.equal(count(hidden, /class="(note|lm-note)/g), 0);

  const icons = render(model, { noteIcons: true });
  assertWellFormed(icons);
  assert.equal(count(icons, /<g class="note lm-note-folded/g), model.hiddenNotes.length);
  assert.equal(count(icons, /class="lm-note-icon"/g), model.hiddenNotes.length);
  assert.equal(count(icons, /class="lm-note-link"/g), 0);
  assert.match(icons, /<title>Kept for 2 years\.<\/title>/);
  assert.match(icons, /data-attach="lake"/);
  assert.match(icons, /\.lm-note-folded:not\(\.lm-open\)>\.lm-note-full/);
  // badges: a fixed spot on their node, whatever is there; half-transparent until pointed at
  const badges = badgesOf(icons);
  assert.equal(badges.length, model.hiddenNotes.length);
  const near = (v, w) => Math.abs(v - w) < 0.11;
  for (const b of badges) {
    const n = model.items.get(b.id);
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    const spot = {
      diamond: [n.x + n.w / 4, n.y - n.h / 4],               // on the middle of its upper right side
      person: [n.x + n.w * 0.2, n.y + n.h * 0.25],           // on its chest
    }[n.shape] ?? [n.x + n.w / 2 - 18, n.y - n.h / 2 + 18];  // inside the top right corner
    assert.ok(near(cx, spot[0]) && near(cy, spot[1]), `badge on ${b.id} (${n.shape}) at its fixed spot`);
    assert.ok(overlap(b, { x0: n.x - n.w / 2, y0: n.y - n.h / 2, x1: n.x + n.w / 2, y1: n.y + n.h / 2 }), `badge on ${b.id} is on it`);
  }
  assert.deepEqual(new Set(badges.map((b) => model.items.get(b.id).shape)), new Set(['box', 'diamond', 'cylinder', 'person']));
  assert.match(icons, /\.lm-note-icon\{opacity:\.55/);
  assert.match(icons, /\.lm-note-folded:hover>\.lm-note-icon/);
  // the badges are not laid out: the map is drawn exactly as without them
  const plain = (svg) => svg.replace(/<style>[^]*?<\/style>/, '').replace(/\n<g class="note lm-note-folded[^]*?<\/g><\/g>/g, '');
  assert.equal(plain(icons), plain(hidden));
  // shown notes are not affected by noteIcons
  assert.equal(render(shownModel, { noteIcons: true }), render(shownModel));
  assert.throws(() => layout(parseFlow(dot), { notes: 'icon' }), /layout: notes must be show or hide, not "icon"/);
});

test('linkIcons puts a link badge on each node with a URL, outermost, its note badge beside it', () => {
  const dot = `digraph t { subgraph lines { A }
    a [URL="https://example.com/a?x=1&y=2"]; b; c [URL="https://example.com/c"]
    d [shape=diamond, href="https://example.com/d"]; p [shape=person, URL="https://example.com/p"]
    a -> b -> c -> d -> p [lines=A]
    n1 [shape=note, label="On a"]; n1 -> a
    n2 [shape=note, label="On b"]; n2 -> b
    n3 [shape=note, label="On d"]; n3 -> d
    n4 [shape=note, label="On p"]; n4 -> p
  }`;
  const model = layout(parseFlow(dot), { notes: 'hide' });
  const plain = render(model, { noteIcons: true });
  const svg = render(model, { noteIcons: true, linkIcons: true });
  assertWellFormed(svg);
  assert.doesNotMatch(plain, /lm-link-icon/);
  assert.doesNotMatch(render(model, { linkIcons: false }), /lm-link-icon/);
  const icons = new Map([...svg.matchAll(/<g class="lm-link-icon" data-node="([^"]+)"><a href="([^"]+)" target="_blank" rel="noopener"><rect x="([\d.-]+)" y="([\d.-]+)" width="22"/g)]
    .map(([, id, href, x, y]) => [id, { href, x0: +x, y0: +y, x1: +x + 22, y1: +y + 22 }]));
  assert.deepEqual([...icons.keys()].sort(), ['a', 'c', 'd', 'p']);
  assert.equal(icons.get('a').href, 'https://example.com/a?x=1&amp;y=2');
  const notes = new Map(badgesOf(svg).map((b) => [b.id, b]));
  const notesBefore = new Map(badgesOf(plain).map((b) => [b.id, b]));
  const near = (v, w) => Math.abs(v - w) < 0.11;
  const centre = (r) => [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2];
  for (const id of ['a', 'c', 'd', 'p']) {
    const n = model.items.get(id), [cx, cy] = centre(icons.get(id));
    // the link badge takes the note badge's spot: a box's top right corner, a diamond's upper right
    // side, a person's chest
    const spot = { diamond: [n.x + n.w / 4, n.y - n.h / 4], person: [n.x + n.w * 0.2, n.y + n.h * 0.25] }[n.shape] ?? [n.x + n.w / 2 - 18, n.y - n.h / 2 + 18];
    assert.ok(near(cx, spot[0]) && near(cy, spot[1]), `link badge on ${id} (${n.shape}) at the outermost spot`);
    const note = notes.get(id);
    if (!note) continue;
    // its note badge beside it, to the left, on the same row, 7 px apart
    assert.ok(near(note.y0, icons.get(id).y0) && near(note.x1 + 7, icons.get(id).x0), `note badge on ${id} left of its link badge (${JSON.stringify([note, icons.get(id)])})`);
    assert.ok(!overlap(note, icons.get(id)), `the badges on ${id} do not overlap`);
  }
  // a note badge on a node without a link stays where it was
  assert.deepEqual(notes.get('b'), notesBefore.get('b'));
  // an open note leaves the link badge in sight
  const full = /<g class="note lm-note-folded[^>]*data-attach="a"[^]*?<g class="lm-note-full">[^]*?<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="([\d.-]+)"/.exec(svg).slice(1).map(Number);
  assert.ok(!overlap({ x0: full[0], y0: full[1], x1: full[0] + full[2], y1: full[1] + full[3] }, icons.get('a')), 'the note on a opens clear of its link badge');
  assert.match(svg, /\.lm-link-icon\{opacity:\.55/);
  // the badges are not laid out: the map is drawn exactly as without them
  const strip = (x) => x.replace(/<style>[^]*?<\/style>/, '').replace(/\n<g class="lm-link-icon"[^]*?<\/a><\/g>/g, '').replace(/\n<g class="note lm-note-folded[^]*?<\/g><\/g>/g, '');
  assert.equal(strip(svg), strip(plain));
});

test('noteIcons: a note with no node has its badge in the top right corner of the map', () => {
  const dot = `digraph t { subgraph lines { A }
    a -> b [lines=A]
    n1 [shape=note, label="Loose"]
  }`;
  const model = layout(parseFlow(dot), { notes: 'hide' });
  const [loose] = badgesOf(render(model, { noteIcons: true }));
  assert.equal(loose.id, undefined);
  const right = Math.max(...model.nodes.map((n) => n.x + n.w / 2)), top = Math.min(...model.nodes.map((n) => n.y - n.h / 2));
  assert.ok(Math.abs(loose.x1 - (right - 7)) < 0.11 && Math.abs(loose.y0 - (top + 7)) < 0.11, JSON.stringify(loose));
});

// The legend: anchors outside the map, or a point the layout keeps clear like a pinned node.
const LEGEND_FLOW = (attrs = '') => `digraph g { ${attrs}
  subgraph lines { A; B }
  a [pos="0,0"]; b [pos="800,0"]; c [pos="800,600"]
  a -> b -> c [lines="A B"]
  a -> c [lines=A]
}`;
const legendRect = (svg) => {
  const m = /<g class="legend"><rect x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)"/.exec(svg);
  const [x, y, w, h] = m.slice(1).map(Number);
  return { x0: x, y0: y, x1: x + w, y1: y + h };
};
const frameOf = (model) => {
  const r = [...model.items.values()].map((n) => ({ x0: n.x - n.w / 2, y0: n.y - n.h / 2, x1: n.x + n.w / 2, y1: n.y + n.h / 2 }));
  for (const e of model.edges) for (const p of e.path) r.push({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
  return { x0: Math.min(...r.map((q) => q.x0)), y0: Math.min(...r.map((q) => q.y0)), x1: Math.max(...r.map((q) => q.x1)), y1: Math.max(...r.map((q) => q.y1)) };
};

test('legend anchors put the legend outside the map, on their side', () => {
  const near = (a, b) => Math.abs(a - b) < 1;
  const sides = {
    'bottom-left': (l, f) => l.y0 >= f.y1 && near(l.x0, f.x0),
    bottom: (l, f) => l.y0 >= f.y1 && near(l.x0 + l.x1, f.x0 + f.x1),
    'bottom-right': (l, f) => l.y0 >= f.y1 && near(l.x1, f.x1),
    'top-left': (l, f) => l.y1 <= f.y0 && near(l.x0, f.x0),
    top: (l, f) => l.y1 <= f.y0 && near(l.x0 + l.x1, f.x0 + f.x1),
    'top-right': (l, f) => l.y1 <= f.y0 && near(l.x1, f.x1),
    'left-top': (l, f) => l.x1 <= f.x0 && near(l.y0, f.y0),
    left: (l, f) => l.x1 <= f.x0 && near(l.y0 + l.y1, f.y0 + f.y1),
    'left-bottom': (l, f) => l.x1 <= f.x0 && near(l.y1, f.y1),
    'right-top': (l, f) => l.x0 >= f.x1 && near(l.y0, f.y0),
    right: (l, f) => l.x0 >= f.x1 && near(l.y0 + l.y1, f.y0 + f.y1),
    'right-bottom': (l, f) => l.x0 >= f.x1 && near(l.y1, f.y1),
  };
  const plain = layout(parseFlow(LEGEND_FLOW()));
  const f = frameOf(plain);
  for (const [anchor, ok] of Object.entries(sides)) {
    const model = layout(parseFlow(LEGEND_FLOW(`legend="${anchor}"`)));
    // the layout does not change
    assert.deepEqual(model.edges.map((e) => e.path), plain.edges.map((e) => e.path), anchor);
    assert.ok(ok(legendRect(render(model)), f), anchor);
  }
  // the default is bottom-left
  assert.equal(render(plain), render(layout(parseFlow(LEGEND_FLOW('legend="bottom-left"')))));
});

test('legendpos centres the legend there, and lines and boxes keep clear of it', () => {
  // pinned nodes: right on the straight way from a to c; the position wins over the anchor.
  // Nothing pinned: where the layout puts b (389,-433) without the legend.
  for (const flow of [LEGEND_FLOW('legendpos="400,300"; legend=top'), LEGEND_FLOW('legendpos="389,-433"').replace(/ \[pos="[^"]*"\]/g, '')]) {
    const model = layout(parseFlow(flow));
    const svg = render(model);
    const l = legendRect(svg);
    const at = /legendpos="(-?\d+),(-?\d+)"/.exec(flow).slice(1).map(Number);
    assert.deepEqual([(l.x0 + l.x1) / 2, (l.y0 + l.y1) / 2], at);
    for (const e of model.edges) {
      for (let i = 1; i < e.path.length; i++) {
        const [p, q] = [e.path[i - 1], e.path[i]];
        const hit = Math.max(p.x, q.x) > l.x0 && Math.min(p.x, q.x) < l.x1 && Math.max(p.y, q.y) > l.y0 && Math.min(p.y, q.y) < l.y1;
        assert.ok(!hit, `edge ${e.id} runs through the legend`);
      }
    }
    for (const n of [...model.nodes, ...model.notes]) {
      const hit = n.x + n.w / 2 > l.x0 && n.x - n.w / 2 < l.x1 && n.y + n.h / 2 > l.y0 && n.y - n.h / 2 < l.y1;
      assert.ok(!hit, `${n.id} overlaps the legend`);
    }
  }
});

test('a legend at a point is no item: items are the nodes and notes, and positions leave it out', () => {
  const model = layout(parseFlow(LEGEND_FLOW('legendpos="400,300"')));
  assert.deepEqual([...model.items.values()], [...model.nodes, ...model.notes]);
  assert.deepEqual(model.legend.at, { x: 400, y: 300 });
  assert.ok(positions(model).every(({ id }) => model.items.has(id)));
});

test('layout without the legend keeps nothing clear for it', () => {
  const model = layout(parseFlow(LEGEND_FLOW('legendpos="400,300"')), { legend: false });
  assert.equal(model.legend.at, null);
  assert.doesNotMatch(render(model, { legend: false }), /class="legend"/);
  // the same layout as without legendpos; a legend rendered anyway goes outside, by its anchor
  const plain = layout(parseFlow(LEGEND_FLOW()));
  assert.deepEqual(model.edges.map((e) => e.path), plain.edges.map((e) => e.path));
  assert.equal(render(model), render(plain));
});

test('a container with an empty or blank label has no title; one with no label is named by its id', () => {
  const flow = (label) => `digraph { subgraph lines { A } subgraph cluster_post { ${label} a; b } a -> b [lines=A] }`;
  for (const theme of ['minimal', 'light']) {
    for (const label of ['label=""', 'label="  "']) {
      const svg = draw(flow(label), { theme });
      assert.doesNotMatch(svg, /class="(group-tab|lm-group-title)/, `${theme}, ${label}`);
      assert.match(svg, /class="lm-group-box"/);
    }
    assert.match(draw(flow(''), { theme }), /class="lm-group-title[^>]*>post</);
  }
  assert.equal(parseFlow(flow('label=""')).groups[0].label, '');
});

// Boxes may overlap (the studio lets one be dropped on another), even on the very same point.
test('boxes pinned on top of each other lay out and render', () => {
  const flow = (b, at) => `digraph { subgraph lines { A B }
  a [pos="0,0"]; b [pos="${at}"; shape=${b}]; c [pos="600,300"]; n [shape=note; label="hi"; pos="0,0"]
  a -> b [lines="A B"]; b -> c [lines=A]; a -> c [lines=B; via="0,0 0,0"]; n -> a }`;
  for (const shape of ['box', 'diamond', 'cylinder', 'person']) {
    for (const at of ['0,0', '10,5']) {
      const model = layout(parseFlow(flow(shape, at)));
      for (const e of model.edges) {
        assert.ok(e.path.length >= 2, `${shape} at ${at}: ${e.id} has a path`);
        assert.ok(e.path.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)), `${shape} at ${at}: ${e.id} ${JSON.stringify(e.path)}`);
      }
      const svg = render(model);
      assert.doesNotMatch(svg, /NaN|undefined/, `${shape} at ${at}`);
    }
  }
});

test('a node without a size fits its label; one with a size keeps it', () => {
  const m = parseFlow(`digraph { subgraph lines { A B C D E F G H I J }
    a [label="A"]; b [label="A rather long label for a box\\nwith a second row"]; c [label="C", width=3, height=2]
    d [label="Decide?", shape=diamond]; p [shape=person]; t [through=true]; h [label="H", height=1.5]
    n [shape=note, label="hi"]; n -> a
    a -> b [lines=A]; b -> c [lines=A]; c -> d [lines=A]; d -> p [lines=A]; p -> t [lines=A]; t -> h [lines=A]
    x -> y [lines="A B C D E F G H I J"] }`);
  const size = (id) => { const n = m.items.get(id); return [n.w, n.h]; };
  assert.deepEqual(size('a'), [120, 60]); // the smallest box
  const [bw, bh] = size('b');
  assert.ok(bw > 250 && bh >= 80, `b grows with its label (${bw}x${bh})`);
  assert.deepEqual(size('c'), [216, 144]);
  assert.deepEqual(size('h'), [120, 108]); // the height set, the width fitted
  assert.deepEqual(size('p'), [140, 140]); // persons and nodes with lines through keep their size
  assert.deepEqual(size('t'), [250, 170]);
  assert.ok(size('d')[0] < 300, 'a short decision is a small diamond');
  // wide enough for the widest bundle at it
  assert.ok(size('x').every((v) => v >= 10 * 9 + 32), `x fits its bundle (${size('x')})`);
  // notes fit their text
  assert.ok(size('n')[0] < 60);
  assert.deepEqual(['a', 'c', 'h', 'n'].map((id) => m.items.get(id).sized), [false, true, true, false]);
  assert.doesNotMatch(render(layout(m)), /NaN|undefined/);
});

test('a box that fits its label leaves room for its link and note badges beside the text', () => {
  const m = layout(parseFlow(`digraph { subgraph lines { A }
    a [label="Web shop", URL="https://x"]; b [label="Mobile app"]; c [label="Payment provider\\n(external)", URL="https://x"]
    d [label="In stock?", shape=diamond]; e [label="Paid?", shape=diamond, URL="https://x"]; f [label="Event bus", shape=queue, URL="https://x"]
    n1 [shape=note, label="n"]; n1 -> a; n2 [shape=note, label="n"]; n2 -> b; n3 [shape=note, label="n"]; n3 -> e; n4 [shape=note, label="n"]; n4 -> d
    a -> b -> c [lines=A]; d -> e -> f [lines=A] }`), { notes: 'hide' });
  const linked = new Set(m.nodes.filter((n) => n.url).map((n) => n.id));
  for (const n of m.nodes) {
    const rows = n.label.split('\n');
    const tw = Math.max(...rows.map((r) => textWidth(r, n.style.fontSize))), th = rows.length * n.style.lineHeight;
    const text = { x0: n.x - tw / 2 - (n.shape === 'queue' ? 8 : 0), x1: n.x + tw / 2, y0: n.y - th / 2, y1: n.y + th / 2 };
    const spots = [];
    if (linked.has(n.id)) spots.push(nodeBadgeAt(n));
    const note = ['a', 'b', 'd', 'e'].includes(n.id) ? { attach: n.id } : null; // n1..n4
    if (note) spots.push(badgeAt(note, m, new Map(), null, linked));
    for (const c of spots) {
      const r = { x0: c.x - BADGE / 2, x1: c.x + BADGE / 2, y0: c.y - BADGE / 2, y1: c.y + BADGE / 2 };
      assert.ok(r.x1 <= text.x0 || text.x1 <= r.x0 || r.y1 <= text.y0 || text.y1 <= r.y0, `${n.id}: a badge at ${JSON.stringify(c)} covers its text ${JSON.stringify(text)}`);
    }
  }
  assert.ok(m.items.get('c').w < 300, 'a link takes only the room it needs');
});

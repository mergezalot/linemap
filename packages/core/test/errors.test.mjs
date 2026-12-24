// Every way a DOT file can be wrong gives a clear linemap error, not a crash further down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow, layout } from '../index.mjs';

const L = 'subgraph lines { A }';
// [what, DOT text, expected message]
const CASES = [
  // the DOT parser rejects a file without a graph before linemap sees it
  ['no graph', '', /Expected .*"digraph"/],
  ['undirected graph', 'graph g { a -- b }', /must be a digraph/],
  ['empty graph', 'digraph g { }', /the graph has no nodes/],
  ['unknown attribute', `digraph g { ${L} a [colour="#fff"] }`, /node a: unknown attribute "colour"/],
  ['unknown shape', `digraph g { ${L} a [shape=hexagon] }`, /node a: unknown shape "hexagon"/],
  ['unknown theme', `digraph g { theme=sepia; ${L} a }`, /graph: unknown theme "sepia"/],
  ['unknown line', `digraph g { ${L} a -> b [lines=B] }`, /edge a->b: unknown line "B"/],
  ['edge without lines', `digraph g { ${L} a -> b }`, /edge a->b has no lines/],
  ['edge with only via', `digraph g { ${L} a -> b [via="1,2"] }`, /DOT line 1: edge a->b has no lines/],
  ['loop', `digraph g { ${L} a -> a [lines=A] }`, /edge a->a is a loop/],
  ['line declared twice', 'digraph g { subgraph lines { A; A } a }', /line "A" declared twice/],
  ['line declared twice, both ways', 'digraph g { subgraph lines { subgraph A { label=x } A [label=y] } a }', /DOT line 1: line "A" declared twice/],
  ['node in two clusters', `digraph g { ${L} subgraph cluster_x { a } subgraph cluster_y { a } }`, /node a is in both/],
  ['cluster used as node', `digraph g { ${L} subgraph cluster_x { a } cluster_x [label=x] }`, /"cluster_x" is a cluster, so it cannot also be a node/],
  ['note carrying lines', `digraph g { ${L} n [shape=note]; n -> a [lines=A] }`, /attaches a note, so it cannot carry lines/],
  ['note linking notes', `digraph g { ${L} n [shape=note]; m [shape=note]; n -> m }`, /links two notes/],
  ['note on two nodes', `digraph g { ${L} n [shape=note]; n -> a; n -> b }`, /note n: attached to both a and b/],
  ['note on a container', `digraph g { ${L} subgraph cluster_x { a } n [shape=note]; n -> cluster_x }`, /a note attaches to a node, not a container/],
  ['bad pos', `digraph g { ${L} a [pos="1.2.3,4"] }`, /node a: pos: expected "x,y", got "1.2.3,4"/],
  ['bad via', `digraph g { ${L} a -> b [lines=A, via="1,2 x"] }`, /edge a->b: via: expected "x,y", got "x"/],
  ['bad width', `digraph g { ${L} a [width=wide] }`, /node a: width: expected a number of inches/],
  ['zero width', `digraph g { ${L} a [width=0] }`, /node a: width: expected a number of inches above zero/],
  ['zero height', `digraph g { ${L} a [height=0.0] }`, /node a: height: expected a number of inches above zero/],
  ['bad fontsize', `digraph g { ${L} a [fontsize=big] }`, /node a: fontsize: expected a number of px, got "big"/],
  ['bad through', `digraph g { ${L} a [through=yes] }`, /node a: through must be true or false, got "yes"/],
  ['through on a diamond', `digraph g { ${L} a [shape=diamond, through=true] }`, /through=true needs one of the shapes/],
  ['named colour', `digraph g { ${L} a [color=red] }`, /node a: color: expected a colour like #1565c0, got "red"/],
  ['bad line colour', 'digraph g { subgraph lines { A [color="#12345"] } a }', /line A: color: expected a colour like #1565c0/],
  ['bad line colour in a subgraph', 'digraph g { subgraph lines { subgraph A { color="#12345" } } a }', /line A: color: expected a colour like #1565c0, got "#12345"/],
  ['unknown line attribute in a subgraph', 'digraph g { subgraph lines { subgraph A { colour="#123456" } } a }', /line A: unknown attribute "colour"/],
  ['node defaults in a line', 'digraph g { subgraph lines { subgraph A { node [height=1] } } a }', /DOT line 1: line "A" takes only attributes/],
  ['lines on an edge in a line', 'digraph g { subgraph lines { subgraph A { a -> b [lines=A] } } }', /DOT line 1: line "A": its edges carry it already/],
  ['lines as a default in a line', 'digraph g { subgraph lines { subgraph A { edge [lines=A]; a -> b } } }', /DOT line 1: line "A": its edges carry it already/],
  ['line named like a container', 'digraph g { subgraph lines { subgraph cluster_a { a -> b } } }', /line "cluster_a": an id that starts with "cluster" is a container's/],
  ['note in a line', 'digraph g { a; n [shape=note]; subgraph lines { subgraph A { a -> n } } }', /attaches a note, so it cannot carry lines/],
  ['node in a line', 'digraph g { subgraph lines { subgraph A { a } } a }', /DOT line 1: line "A" takes only attributes/],
  ['colour breaking out', 'digraph g { subgraph lines { A [color="red\\" onload=\\"x"] } a }', /line A: color: expected a colour/],
  ['bad fillcolor', `digraph g { ${L} subgraph cluster_x { fillcolor=blue; a } }`, /cluster cluster_x: fillcolor: expected a colour/],
  ['javascript URL', `digraph g { ${L} a [URL="javascript:alert(1)"] }`, /node a: URL must be http\(s\), mailto or relative, got "javascript:alert\(1\)"/],
  ['data href', `digraph g { ${L} a [href="data:text/html,x"] }`, /node a: URL must be http\(s\), mailto or relative/],
  ['unknown legend anchor', `digraph g { legend=middle; ${L} a }`, /graph: unknown legend "middle" \(known: bottom-left, bottom,/],
  ['bad legendpos', `digraph g { legendpos="1,2,3"; ${L} a }`, /graph: legendpos: expected "x,y", got "1,2,3"/],
  ['the legend\'s id', `digraph g { legendpos="0,0"; ${L} "(legend)" }`, /node \(legend\): this id is taken by the legend/],
  ['scenario with an unknown line', `digraph g { ${L} a; subgraph scenarios { subgraph s { lines = "A B" } } }`, /DOT line 1: scenario s: unknown line "B"/],
  ['scenario with an unknown node', `digraph g { ${L} a; subgraph scenarios { subgraph s { nodes = "a b" } } }`, /DOT line 1: scenario s: unknown node "b"/],
  ['misspelt scenario attribute', `digraph g { ${L} a; subgraph scenarios { subgraph s { desc = "x" } } }`, /scenario s: unknown attribute "desc"/],
  ['scenario declared twice', `digraph g { ${L} a; subgraph scenarios { subgraph s { } subgraph s { } } }`, /DOT line 1: scenario "s" declared twice/],
  ['scenario without a name', `digraph g { ${L} a; subgraph scenarios { { label = x } } }`, /DOT line 1: "subgraph scenarios" takes only scenarios/],
  ['scenario named like a container', `digraph g { ${L} a; subgraph scenarios { subgraph cluster_s { } } }`, /scenario "cluster_s": an id that starts with "cluster" is a container's/],
  ['node statement in a scenario', `digraph g { ${L} a; subgraph scenarios { subgraph s { a } } }`, /DOT line 1: scenario "s" takes only attributes/],
  ['edge in a scenario', `digraph g { ${L} a; subgraph scenarios { subgraph s { a -> b } } }`, /DOT line 1: scenario "s" takes only attributes/],
  ['container without members', `digraph g { ${L} subgraph cluster_x { label=X } a -> cluster_x [lines=A] }`, /container cluster_x has no members/],
];

for (const [what, dot, message] of CASES) {
  test(what, () => {
    assert.throws(() => layout(parseFlow(dot)), message);
  });
}

test('lines as subgraphs: label and color, both optional; the node form still works', () => {
  const { lines, groups } = parseFlow(`digraph g {
    subgraph lines { F [label="Express", color="#c62828"] }
    node [shape=box]
    subgraph lines {
      label = "Lines"; rank = same  // about the block, not lines
      subgraph A { label = "Letter"; color = "#1565C0" }
      subgraph B { graph [label="Parcel"] /* no color */ }
      subgraph C { color = "#abc" }
      subgraph D {}
    }
    a -> b [lines="A D F"] }`);
  assert.deepEqual(lines.map((l) => [l.id, l.label, l.auto === undefined ? l.color : 'auto']), [
    ['F', 'Express', '#c62828'], ['A', 'Letter', '#1565c0'], ['B', 'Parcel', 'auto'], ['C', 'C', '#aabbcc'], ['D', 'D', 'auto'],
  ]);
  assert.deepEqual(groups, []);
});

test('routes: an edge written in a line carries it, whatever else names lines', () => {
  const m = parseFlow(`digraph g {
    { node [height=2] a; b }
    subgraph cluster_x { c }
    edge [lines="B"]
    subgraph lines {
      subgraph A { label = "Letter"
        a -> b -> c           // a chain
        b -> c [label="Yes"]
        cluster_x -> d
      }
      subgraph B { a -> {b d} }
      subgraph "odd id" { a -> b }
    }
    c -> e; a -> b [via="1,2"]
  }`);
  assert.deepEqual(m.edges.map((e) => [e.id, e.lines.map((l) => l.id).join(), e.label]), [
    ['a->b', 'A,B,odd id', null], ['b->c', 'A', 'Yes'], ['cluster_x->d', 'A', null], ['a->d', 'B', null], ['c->e', 'B', null],
  ]);
  assert.deepEqual(m.edges[0].via, [{ x: 1, y: 2 }]);
  // a mention in a route changes neither a node's defaults nor its container
  assert.deepEqual(m.nodes.map((n) => [n.id, n.h, n.group]), [['a', 144, null], ['b', 144, null], ['c', m.nodes[2].h, 'cluster_x'], ['d', m.nodes[2].h, null], ['e', m.nodes[2].h, null]]);
});

test('a chain may have a stop per line', () => {
  const m = parseFlow(`digraph g {
    subgraph lines {
      subgraph A {
        // two at once
        {a b} -> c
          -> {d e} -> f
          -> g [label="x"] // last
      }
    }
  }`);
  assert.deepEqual(m.edges.map((e) => e.id), ['a->c', 'b->c', 'c->d', 'c->e', 'd->f', 'e->f', 'f->g']);
  assert.deepEqual([...new Set(m.edges.map((e) => e.label))], ['x']);
});

// https://github.com/mergezalot/linemap/issues/25. When this fails, the parser has learned it: the
// workarounds that name the issue can go (the editor's shape of a chain, the samples, the README)
test('not yet: a line break next to a group, or a comment between two stops', () => {
  for (const chain of ['{a b}\n -> c', 'a ->\n {b c}', 'a // x\n -> b', 'a -> b // x\n [label=y]']) {
    assert.throws(() => parseFlow(`digraph g { subgraph lines { subgraph A { ${chain}\n } } }`), /Expected/, chain);
  }
});

test('good colours and URLs pass', () => {
  const m = parseFlow(`digraph g { subgraph lines { A [color="#ABC"]; B [color="#1565C0"] }
    a [URL="https://example.com", fontcolor="#000"]; b [href="mailto:x@example.com"]; c [URL="docs/a.html#x"]; d [href="?q=1"]
    a -> b -> c -> d [lines="A B"] }`);
  assert.deepEqual(m.lines.map((l) => l.color), ['#aabbcc', '#1565c0']);
  assert.deepEqual(m.nodes.map((n) => n.url), ['https://example.com', 'mailto:x@example.com', 'docs/a.html#x', '?q=1']);
});

// Reads a DOT file (parsed by @ts-graphviz/ast) into plain lists, with Graphviz's own rules for
// default attributes and subgraph membership. Nothing here knows about shapes or styles.
import { parse } from '@ts-graphviz/ast';
import { parseRich, plainOf, RICH_LABEL } from './rich.mjs';

// DOT string values. A quoted string keeps its escapes: `\n`, `\l`, `\r` break the line,
// backslash-newline continues it. An HTML-like string <...> is read by rich.mjs: whitespace
// collapses, `<br/>` breaks the line, <b> <i> <u> <s> <font color> style the text, any other tag
// is an error. Lines are trimmed in both cases. Values are the plain text; the rows of an
// HTML-like label also go under attrs[RICH_LABEL] (see rich.mjs).
export function text(lit) {
  if (lit.quoted === 'html') return plainOf(parseRich(lit.value));
  const s = lit.value.replace(/\\\r?\n/g, '').replace(/\\([nlr\\])/g, (_, c) => (c === '\\' ? '\\' : '\n'));
  return s.split('\n').map((r) => r.trim()).join('\n').trim();
}

const attrsOf = (stmt) => {
  const out = {};
  for (const a of stmt.children.filter((c) => c.type === 'Attribute')) {
    const key = a.key.value;
    let value;
    try {
      value = text(a.value);
    } catch (err) {
      throw new Error(`DOT ${where(stmt)}: ${key}: ${err.message}`);
    }
    out[key] = value;
    if (key === 'label' && a.value.quoted === 'html') out[RICH_LABEL] = { text: value, rows: parseRich(a.value.value) };
  }
  return out;
};

// The ids in an attribute that lists some, such as `lines="A B"`.
export const idsIn = (value) => (value ?? '').split(/[\s,]+/).filter(Boolean);
// The ids of the lines an edge of readDot carries: the line it is written in, or its `lines`.
export const linesOf = (edge) => (edge.on !== null ? [edge.on] : idsIn(edge.attrs.lines));

// Where the statements about each thing are in a DOT text: a list of { kind, start, end (offsets,
// end exclusive, trailing blanks left out), line, endLine (1-based, inclusive) } in text order:
//   { kind: 'node', id }            a node statement (`a [..]`; also one that only restates `pos`)
//   { kind: 'edge', pairs, ids, stops }   an edge statement: each edge [from, to] it makes (a -> b
//                                   -> c makes two), every id it names (nodes, notes, clusters), and
//                                   where: { ids, line, endLine } for each end (a, b and c)
//   { kind: 'group', id }           a `subgraph cluster… { }` block, all of it (one per block)
//   { kind: 'line', id }            a line declared in `subgraph lines` (`subgraph A { .. }` or `A [..]`)
//   { kind: 'scenario', id }        a scenario declared in `subgraph scenarios` (`subgraph lost { .. }`)
// Throws as readDot does on a text it cannot read.
export const statementsOf = (source) => readDot(source).statements;

const where = (stmt) => `line ${stmt.location?.start.line ?? '?'}`;

export function readDot(source) {
  const graph = parse(source).children.find((c) => c.type === 'Graph');
  if (!graph) throw new Error('no graph in DOT file');
  if (!graph.directed) throw new Error('the graph must be a digraph');

  const out = { id: graph.id?.value ?? 'graph', attrs: {}, lines: [], scenarios: [], clusters: [], nodes: [], edges: [], statements: [] };
  // where each statement is in the text (see statementsOf)
  const at = (stmt, entry) => {
    const loc = stmt.location;
    if (!loc) return;
    // the parser's end runs on over trailing blanks and line breaks; stop at the last character
    let end = loc.end.offset;
    while (end > loc.start.offset && /\s/.test(source[end - 1])) end--;
    let endLine = loc.start.line;
    for (let i = loc.start.offset; i < end; i++) if (source[i] === '\n') endLine++;
    out.statements.push({ ...entry, start: loc.start.offset, end, line: loc.start.line, endLine });
  };
  const nodeById = new Map();
  const clusterById = new Map();

  // A node belongs to every subgraph it is mentioned in; its container is the deepest cluster.
  const mention = (id, scope, attrs, stmt, explicit = false) => {
    if (scope.inLines) throw new Error(`DOT ${where(stmt)}: only line declarations belong in "subgraph lines"`);
    let n = nodeById.get(id);
    if (!n) {
      n = { id, attrs: { ...scope.node }, clusters: new Set() };
      nodeById.set(id, n);
      out.nodes.push(n);
    }
    Object.assign(n.attrs, attrs);
    if (explicit) n.explicit = true;
    if (scope.cluster) n.clusters.add(scope.cluster);
  };

  const declareLine = (id, attrs, stmt) => {
    if (out.lines.some((l) => l.id === id)) throw new Error(`DOT ${where(stmt)}: line "${id}" declared twice`);
    out.lines.push({ id, attrs });
    at(stmt, { kind: 'line', id });
  };

  const targetIds = (t, stmt) => {
    if (t.type === 'NodeRef') return [t.id.value];
    if (t.type === 'NodeRefGroup') return t.children.filter((c) => c.type === 'NodeRef').map((c) => c.id.value);
    throw new Error(`DOT ${where(stmt)}: subgraphs as edge ends are not supported; use {a b} for several nodes, or the cluster id (a -> cluster_x) for its box`);
  };

  // A line is a subgraph of `subgraph lines` with its attributes and its route, the edges it runs
  // along: `subgraph A { label = "Letter"; color = "#1565c0"; a -> b -> c }`. (Graphviz draws just
  // the edges; for the other form, `A [..]` with the edges elsewhere, it draws a node too.)
  const readLine = (s, scope) => {
    const id = s.id.value;
    if (id.startsWith('cluster')) throw new Error(`DOT ${where(s)}: line "${id}": an id that starts with "cluster" is a container's`);
    const attrs = {};
    declareLine(id, attrs, s);
    for (const c of s.children) {
      const edges = c.type === 'Edge' || (c.type === 'AttributeList' && c.kind === 'Edge');
      if (edges && attrsOf(c).lines !== undefined) throw new Error(`DOT ${where(c)}: line "${id}": its edges carry it already; an edge with lines="..." goes outside "subgraph lines"`);
      if (!edges && c.type !== 'Attribute' && c.type !== 'Comment' && !(c.type === 'AttributeList' && c.kind === 'Graph')) {
        throw new Error(`DOT ${where(c)}: line "${id}" takes only attributes, such as label = "Letter", and edges`);
      }
    }
    const { lines, ...edge } = scope.edge; // the line instead of a default from outside
    walk(s.children, { ...scope, edge, inLines: false, onLine: id }, attrs);
  };

  // A scenario is a subgraph of `subgraph scenarios` with nothing but attributes: it names the lines
  // and nodes it groups (`lines = "A B"; nodes = "a b"`), so it is no mention of them, neither here
  // nor for Graphviz, which ignores it.
  const readScenarios = (stmts) => {
    for (const s of stmts) {
      if (s.type === 'Comment' || s.type === 'Attribute') continue;
      const id = s.type === 'Subgraph' ? s.id?.value : undefined;
      if (id === undefined) throw new Error(`DOT ${where(s)}: "subgraph scenarios" takes only scenarios, each a subgraph with a name: subgraph lost { label = "..." }`);
      if (id.startsWith('cluster')) throw new Error(`DOT ${where(s)}: scenario "${id}": an id that starts with "cluster" is a container's`);
      if (out.scenarios.some((x) => x.id === id)) throw new Error(`DOT ${where(s)}: scenario "${id}" declared twice`);
      const attrs = {};
      for (const c of s.children) {
        if (c.type === 'Attribute') attrs[c.key.value] = text(c.value);
        else if (c.type === 'AttributeList' && c.kind === 'Graph') Object.assign(attrs, attrsOf(c));
        else if (c.type !== 'Comment') throw new Error(`DOT ${where(c)}: scenario "${id}" takes only attributes, such as lines = "A B" and nodes = "a b"`);
      }
      out.scenarios.push({ id, attrs, line: s.location?.start.line });
      at(s, { kind: 'scenario', id });
    }
  };

  // `scope` carries the defaults set by `node [...]` and `edge [...]`, which apply to what follows
  // them in the same subgraph and in nested ones.
  const walk = (stmts, scope, target) => {
    for (const s of stmts) {
      if (s.type === 'Attribute') {
        target[s.key.value] = text(s.value);
      } else if (s.type === 'AttributeList') {
        const a = attrsOf(s);
        if (s.kind === 'Node') scope.node = { ...scope.node, ...a };
        else if (s.kind === 'Edge') scope.edge = { ...scope.edge, ...a };
        else Object.assign(target, a);
      } else if (s.type === 'Node') {
        if (scope.inLines) {
          declareLine(s.id.value, { ...scope.node, ...attrsOf(s) }, s);
        } else {
          mention(s.id.value, scope, attrsOf(s), s, true);
          at(s, { kind: 'node', id: s.id.value });
        }
      } else if (s.type === 'Edge') {
        if (scope.inLines) throw new Error(`DOT ${where(s)}: edges do not belong in "subgraph lines"`);
        const ends = s.targets.map((t) => targetIds(t, s));
        for (const ids of ends) for (const id of ids) mention(id, scope, {}, s);
        const attrs = { ...scope.edge, ...attrsOf(s) };
        for (let i = 1; i < ends.length; i++) {
          for (const from of ends[i - 1]) for (const to of ends[i]) out.edges.push({ from, to, attrs, on: scope.onLine ?? null, line: s.location?.start.line });
        }
        at(s, { kind: 'edge', pairs: ends.slice(1).flatMap((tos, i) => ends[i].flatMap((from) => tos.map((to) => [from, to]))), ids: [...new Set(ends.flat())], stops: s.targets.map((t, i) => ({ ids: ends[i], line: t.location.start.line, endLine: t.location.end.line })) });
      } else if (s.type === 'Subgraph') {
        const id = s.id?.value;
        if (scope.inLines && id !== undefined) {
          readLine(s, scope);
          continue;
        }
        if (id === 'scenarios' && !scope.cluster) {
          readScenarios(s.children);
          continue;
        }
        const inner = { ...scope };
        let innerTarget = {};
        if (id === 'lines' && !scope.cluster) {
          inner.inLines = true;
        } else if (id?.startsWith('cluster')) {
          let c = clusterById.get(id);
          if (!c) {
            c = { id, attrs: {}, parent: scope.cluster };
            clusterById.set(id, c);
            out.clusters.push(c);
          }
          inner.cluster = c;
          innerTarget = c.attrs;
          at(s, { kind: 'group', id });
        }
        walk(s.children, inner, innerTarget);
      }
    }
  };
  walk(graph.children, { node: {}, edge: {}, cluster: null }, out.attrs);

  // An edge end named like a cluster is that cluster's box, not a node.
  out.nodes = out.nodes.filter((n) => {
    if (!clusterById.has(n.id)) return true;
    if (n.explicit) throw new Error(`"${n.id}" is a cluster, so it cannot also be a node`);
    return false;
  });

  const ancestors = (c) => (c ? [c, ...ancestors(c.parent)] : []);
  for (const n of out.nodes) {
    const deepest = [...n.clusters].sort((a, b) => ancestors(b).length - ancestors(a).length)[0] ?? null;
    for (const c of n.clusters) {
      if (!ancestors(deepest).includes(c)) throw new Error(`node ${n.id} is in both ${c.id} and ${deepest.id}`);
    }
    n.cluster = deepest;
    delete n.clusters;
    delete n.explicit;
  }
  return out;
}

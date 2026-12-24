// Edits to a flow's DOT text, for the studio's edit mode. Each change is spliced into the text at
// the offsets the DOT parser reports, so comments, layout, quoting and attribute order stay as
// written and a diff shows only the change. Ops (ids are DOT ids; points are px, y down, as `pos`):
//   { op: 'pos', id, x, y }                           pin a node or note there
//   { op: 'unpin', id }                               its pos goes from every statement of it (a
//                                                     statement that set only the pos goes too); no
//                                                     pos: nothing changes
//   { op: 'via', from, to, points: [[x, y], ...] }    the edge's via points; [] removes them
//   { op: 'addNode', id, x, y, label, shape, group }  a new node, in container `group` (a cluster
//                                                     id) if given; pinned at x, y if given, else
//                                                     the layout places it; label, shape optional; a
//                                                     label may have line breaks (written as `\n`); a
//                                                     note's label with <b> <i> <u> <s> <br/> or
//                                                     <font color> is written as label=<…> (line
//                                                     breaks as <br/>, other < > & escaped)
//   { op: 'removeNode', id }                          the node and every edge to or from it
//   { op: 'addEdge', from, to, lines: [ids] }         lines [] or none: a note's attachment
//   { op: 'removeEdge', from, to }
//   { op: 'moveEdge', from, to, newFrom, newTo }      the same edge (lines, label, via), new ends
//   { op: 'size', id, w, h }                          a node's or note's size, px (written in inches)
//   { op: 'lines', from, to, lines: [ids] }           the lines the edge carries, at least one
// An edge of a line's route is written in the line's subgraph, in `subgraph lines`; any other edge
// names its lines itself (`lines="A B"`). A line that has a route, or has no edges at all yet, gets
// new edges there, unless the edge names its lines already. Routes stay chains: a new edge goes on
// the end (or the start) of a chain it continues, and joins two it links. A chain is written with
// each stop on a line of its own (see "the shape of a chain").
// Containers (cluster subgraphs). A node is in the deepest cluster it is mentioned in, so moving
// it moves its mentions: its node statements go into the new container, and its edges written in
// a container it leaves go to the deepest container both ends share (an end that stays keeps a bare
// mention where it was). A note moves with the node it is attached to. Node and edge defaults
// (`node [...]`) are those where the statement is written now.
//   { op: 'addGroup', id, label, parent }             an empty container (id starts with `cluster`)
//                                                     at the end of container `parent`, or the top
//   { op: 'group', id, label, ids, parent }           a new container holding the nodes `ids`; id:
//                                                     `cluster_<id>`, unless it starts with cluster
//   { op: 'moveTo', ids, group }                      the nodes into container `group` (none: the
//                                                     top of the graph); a container left empty stays
//   { op: 'removeGroup', id }                         the container goes, its statements are written
//                                                     in its parent (members and nested containers
//                                                     move there); edges to its box go. If it sets
//                                                     node or edge defaults it stays a plain subgraph
//   { op: 'removeGroup', id, deep: true }             the container with all it holds: its block (with
//                                                     nested containers and comments in it) goes, and
//                                                     so do its member nodes' statements elsewhere,
//                                                     the notes attached to members, and every edge
//                                                     to or from a member or a container box in it
// Text:
//   { op: 'label', id, text }                         the label of a node, note or container (a
//                                                     cluster id): set where it is set last (earlier
//                                                     settings of it go), else added to its first
//                                                     declaration. Quoted, line breaks as `\n`; a
//                                                     note's text with rich tags as label=<…>, as
//                                                     addNode. A container's is `label = "…"`.
// Scenarios (`subgraph scenarios`): a node or container that an edit takes off the map goes from the
// `nodes` of each scenario that names it.
// labelSource(text, id) gives a label back as such a text, for a dialog to edit (see below).
// editDot checks only what it needs to place a change; parseFlow on the result says whether the
// flow is still valid (a loop, a label conflict, an unknown line).
import { idsIn, linesOf, readDot, text as textOf } from './dot.mjs';
import { parse } from '@ts-graphviz/ast';
import { hasRichTags, toHtml } from './rich.mjs';

export function editDot(text, ops) {
  return tidyScenarios(text, applyOps(text, ops));
}
function applyOps(text, ops) {
  for (const op of Array.isArray(ops) ? ops : [ops]) {
    const fn = OPS[op?.op];
    if (!fn) throw new Error(`editDot: unknown op "${op?.op}"`);
    const out = fn(scan(text), op);
    // an op may be made of other ops, each applied to the text the one before left
    text = out.ops ? applyOps(text, out.ops) : apply(text, out);
  }
  return text;
}
// Takes what is in `before`, but no longer in `after`, from the `nodes` of the scenarios. (An id
// that was never there is parseFlow's to report.)
function tidyScenarios(before, after) {
  if (after === before || !after.includes('scenarios')) return after;
  const { scenarios } = scan(after);
  if (!scenarios.length) return after;
  const ids = (text) => { const dot = readDot(text); return [...dot.nodes, ...dot.clusters].map((x) => x.id); };
  const left = new Set(ids(after));
  const gone = new Set(ids(before).filter((id) => !left.has(id)));
  if (!gone.size) return after;
  const splices = [];
  for (const s of scenarios) {
    for (const c of s.children) {
      for (const a of c.type === 'Attribute' ? [c] : c.type === 'AttributeList' ? c.children : []) {
        if (a.type !== 'Attribute' || a.key.value !== 'nodes') continue;
        const named = idsIn(textOf(a.value)), rest = named.filter((id) => !gone.has(id));
        if (rest.length === named.length) continue;
        splices.push(!rest.length && a === c ? replaceStmt(after, c, [])
          : { at: a.value.location.start.offset, end: a.value.location.end.offset, text: quote(rest.join(' ')) });
      }
    }
  }
  return apply(after, splices);
}

// ---------- reading ----------

// The statements about nodes and edges, each with the body (graph or subgraph) it is written in.
// body.chain: the clusters around it, outermost first; body.line: the line whose subgraph it is
// (its edges are the line's route), or null. doc.scenarios: the subgraphs in `subgraph scenarios`.
function scan(text) {
  const graph = parse(text).children.find((c) => c.type === 'Graph');
  if (!graph) throw new Error('no graph in DOT file');
  const doc = { text, graph: null, bodies: [], stmts: [], scenarios: [] };
  const visit = (node, chain, inLines, line = null) => {
    const body = { node, chain, cluster: chain.at(-1) ?? null, line };
    doc.bodies.push(body);
    for (const c of node.children) {
      if (c.type === 'Subgraph') {
        const id = c.id?.value;
        if (inLines && id !== undefined) visit(c, chain, false, id);
        else if (inLines || (id === 'lines' && !body.cluster)) visit(c, chain, true);
        else if (id === 'scenarios' && !body.cluster) doc.scenarios.push(...c.children.filter((x) => x.type === 'Subgraph'));
        else visit(c, id?.startsWith('cluster') ? [...chain, id] : chain, false);
      } else if (inLines) {
        continue;
      } else if (c.type === 'Node') {
        doc.stmts.push({ s: c, body, kind: 'node', id: c.id.value });
      } else if (c.type === 'Edge') {
        const ends = c.targets.map((t) => (t.type === 'NodeRef' ? [t.id.value]
          : t.type === 'NodeRefGroup' ? t.children.filter((x) => x.type === 'NodeRef').map((x) => x.id.value) : []));
        doc.stmts.push({ s: c, body, kind: 'edge', ends });
      }
    }
    return body;
  };
  doc.graph = visit(graph, [], false);
  return doc;
}

const pairsOf = (st) => {
  const out = [];
  for (let i = 1; i < st.ends.length; i++) for (const a of st.ends[i - 1]) for (const b of st.ends[i]) out.push([a, b]);
  return out;
};
const edgeStmts = (doc, from, to) => doc.stmts.filter((st) => st.kind === 'edge' && pairsOf(st).some(isPair(from, to)));
const ownAttr = (st, key) => st.s.children.filter((c) => c.type === 'Attribute' && c.key.value === key).at(-1) ?? null;
const isPair = (from, to) => ([a, b]) => a === from && b === to;
const isSingle = (st) => pairsOf(st).length === 1;
const mentions = (st, id) => (st.kind === 'node' ? st.id === id : st.ends.some((ids) => ids.includes(id)));

// ---------- writing ----------

// The label of a node, note or container as text to edit: what `label` op takes back. A quoted
// label with its escapes undone (`\n` as a real line break); an HTML-like one as its source
// between < >, line breaks in it read as spaces and <br/> as a line break. No label: the
// node's id, or the container's id less its cluster prefix (what the map shows). Unknown id throws.
export function labelSource(text, id) {
  const doc = scan(text);
  const lit = labelSetters(doc, id).at(-1)?.attr.value;
  if (lit) {
    if (lit.quoted === 'html') return lit.value.replace(/[ \t]*\r?\n[ \t]*/g, ' ').replace(/<br\s*\/?>/gi, '\n');
    if (lit.quoted) return lit.value.replace(/\\(\r?\n|.)/g, (_, c) => (/^[nlr]$/.test(c) ? '\n' : /\n/.test(c) ? '' : c));
    return lit.value;
  }
  // a label from `node [label=…]` defaults, or none
  const flow = readDot(text);
  if (clusterBody(doc, id)) return flow.clusters.find((c) => c.id === id).attrs.label ?? id.replace(/^cluster_?/, '');
  return flow.nodes.find((n) => n.id === id).attrs.label ?? id;
}

const KEYWORDS = /^(node|edge|graph|digraph|subgraph|strict)$/i;
export function idText(id) {
  id = String(id);
  if ((/^[A-Za-z_\u0080-￿][\w\u0080-￿]*$/.test(id) && !KEYWORDS.test(id)) || /^-?(\.\d+|\d+(\.\d*)?)$/.test(id)) return id;
  return quote(id);
}
const quote = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n|\r/g, '\\n')}"`;
const pointText = ([x, y]) => `${Math.round(x)},${Math.round(y)}`;

// Where a statement really ends: its location may run on over the whitespace after it.
function endOf(text, s) {
  let e = s.location.end.offset;
  while (e > s.location.start.offset && /\s/.test(text[e - 1])) e--;
  return e;
}
const lineStart = (text, at) => text.lastIndexOf('\n', at - 1) + 1;
// The statement is alone on its line(s): only whitespace before it, and only `;`, whitespace and
// maybe a line comment after it (comment: where that comment starts).
function layoutOf(text, s) {
  const start = s.location.start.offset;
  let end = endOf(text, s);
  const semi = text[end - 1] === ';' || /^[ \t]*;/.test(text.slice(end));
  let after = end;
  while (/[ \t;]/.test(text[after] ?? '')) after++;
  const comment = text.startsWith('//', after) || text[after] === '#' ? after : -1;
  const eol = comment >= 0 ? text.indexOf('\n', after) : after;
  const ls = lineStart(text, start);
  const own = /^[ \t]*$/.test(text.slice(ls, start)) && (eol < 0 || eol >= text.length || text[eol] === '\n' || text[eol] === '\r');
  if (text[end - 1] === ';') end--;
  return { start, end, after, own, semi, comment, eol: eol < 0 ? text.length : eol, indent: text.slice(ls, start).match(/^[ \t]*/)[0] };
}

// ---------- the shape of a chain ----------

// A chain of two or more edges is written with each stop on a line of its own, the arrow first:
//   a
//     -> b
//     -> {c d} -> e
//     -> f   // a comment
// A single edge is on one line, and a chain the file has on one line stays so.
// Workaround for https://github.com/mergezalot/linemap/issues/25: the parser takes no line break
// between a {group} and an arrow, and no comment between two stops. So the stop after a group goes
// on the group's line, and the comment after a chain stays at its end when the chain grows.
const stopText = (text, st, i) => text.slice(st.s.targets[i].location.start.offset, st.s.targets[i].location.end.offset).trim();
const stopEnd = (text, st, i) => text.slice(0, st.s.targets.at(i).location.end.offset).trimEnd().length;
const chainEnd = (text, st) => stopEnd(text, st, -1);
// what is written between stop i and the next: the arrow and the blanks around it
const gapText = (text, st, i) => text.slice(stopEnd(text, st, i), st.s.targets[i + 1].location.start.offset);
const gaps = (text, st) => st.s.targets.slice(1).map((_, i) => gapText(text, st, i));
const isGroup = (st, i) => st.s.targets.at(i).type !== 'NodeRef';
// to stay on one line: a chain that is on one, or a statement with others on its line
const isFlat = (text, st) => !gaps(text, st).some((g) => g.includes('\n')) && (st.ends.length > 2 || !layoutOf(text, st.s).own);
// the arrow after a stop; indent: that of the line the chain starts on, null: all on one line
const arrowAfter = (group, indent) => (group || indent === null ? ' -> ' : `\n${indent}  -> `);
// the stops of a statement as a chain
const chainText = (text, st, indent) => st.s.targets
  .map((_, i) => (i ? arrowAfter(isGroup(st, i - 1), indent) : '') + stopText(text, st, i)).join('');
// the line comment after a statement on lines of its own, with the blanks before it, or ''
function commentOf(text, s) {
  const L = layoutOf(text, s);
  return L.own && L.comment >= 0 && !L.semi ? text.slice(L.end, L.eol).trimEnd() : '';
}
// removes a statement with its lines, the comment after it too
function dropLines(text, s) {
  const L = layoutOf(text, s);
  return { at: lineStart(text, L.start), end: Math.min(text.length, L.eol + (text[L.eol] === '\r' ? 2 : 1)), text: '' };
}

// Splices: { at, end, text }; applied from the back, so offsets stay valid. Overlaps are a bug.
function apply(text, splices) {
  const list = [...splices].sort((a, b) => b.at - a.at || b.end - a.end);
  for (let i = 1; i < list.length; i++) {
    if (list[i].end > list[i - 1].at) throw new Error('editDot: overlapping changes');
  }
  for (const { at, end, text: t } of list) text = text.slice(0, at) + t + text.slice(end);
  return text;
}

// Replace a statement by others (none: remove it, with its line if it had one to itself).
function replaceStmt(text, s, pieces) {
  const L = layoutOf(text, s);
  if (!pieces.length) {
    // a line comment after it stays, on its own line
    if (L.own && L.comment < 0) {
      const ls = lineStart(text, L.start);
      let e = L.after;
      if (text[e] === '\r') e++;
      if (text[e] === '\n') e++;
      return { at: ls, end: e, text: '' };
    }
    return { at: L.start, end: L.after, text: '' };
  }
  const sep = L.own ? `\n${L.indent}` : '; ';
  return { at: L.start, end: L.end, text: pieces.join(sep) };
}
// Put a statement right after another one, in the same body.
function afterStmt(text, s, piece) {
  const L = layoutOf(text, s);
  // after the line comment that follows it, if any
  const end = L.own && L.comment >= 0 ? L.eol : L.semi ? text.indexOf(';', L.end) + 1 : L.end;
  return { at: end, end, text: L.own ? `\n${L.indent}${piece}` : ` ${piece};` };
}
// Put statements at the end of a body (the graph or a subgraph). A piece may be a function of the
// indent its lines get (null: the body is on one line). `gone`: statements other changes remove,
// so the new ones do not go after them.
function appendTo(text, body, pieces, gone = new Set()) {
  pieces = [pieces].flat();
  const n = body.node;
  let close = n.location.end.offset;
  while (close > 0 && text[close - 1] !== '}') close--;
  close--; // the closing brace
  const open = text.indexOf('{', n.id?.location?.end.offset ?? n.location.start.offset);
  const last = n.children.filter((c) => !gone.has(c)).at(-1);
  let at = last ? endOf(text, last) : open + 1;
  if (last && /^[ \t]*;/.test(text.slice(at))) at = text.indexOf(';', at) + 1;
  const multiline = text.slice(open, close).includes('\n');
  if (multiline) {
    // as the last statement, unless that is on the line the body starts on
    const own = last && lineStart(text, last.location.start.offset) > n.location.start.offset;
    const indent = own ? text.slice(lineStart(text, last.location.start.offset), last.location.start.offset).match(/^[ \t]*/)[0]
      : `${text.slice(lineStart(text, n.location.start.offset)).match(/^[ \t]*/)[0]}  `;
    return { at, end: at, text: pieces.map((p) => `\n${indent}${typeof p === 'function' ? p(indent) : p}`).join('') };
  }
  pieces = pieces.map((p) => (typeof p === 'function' ? p(null) : p));
  // the parser takes no `;` after a subgraph
  const sep = (prev) => (/}\s*$/.test(prev) ? ' ' : '; ');
  const joined = pieces.map((p, i) => (i ? sep(pieces[i - 1]) : '') + p).join('');
  if (last) return { at, end: at, text: `${last.type === 'Subgraph' || text[at - 1] === ';' ? ' ' : '; '}${joined}` };
  if (n.children.length) return { at, end: at, text: ` ${joined}${sep(joined).trim() ? ';' : ''}` };
  return { at: open + 1, end: close, text: ` ${joined} ` };
}

// The attribute lists of a statement: from the first `[` after its id or targets, to its end.
function attrSpan(text, st) {
  const head = st.kind === 'node' ? st.s.id.location.end.offset : st.s.targets.at(-1).location.end.offset;
  const L = layoutOf(text, st.s);
  const open = text.indexOf('[', head);
  return open >= 0 && open < L.end ? { open, close: text.lastIndexOf(']', L.end), end: L.end } : { open: -1, head, end: L.end };
}
// The attribute lists as written, e.g. ` [lines="A B", label="x"]`, or ''.
function attrsText(text, st) {
  const a = attrSpan(text, st);
  return a.open < 0 ? '' : ` ${text.slice(a.open, a.close + 1)}`;
}
// Set an attribute: its value replaced where the statement sets it, else added to its last list.
// (value: a string, quoted; or { raw }, written as it is)
const valueText = (v) => (typeof v === 'object' ? v.raw : quote(v));
function setAttr(text, st, key, value) {
  return setAttrs(text, st, [[key, value]])[0];
}
// Set several attributes: those the statement sets are replaced there, the others are added
// together to its last list (or a new one).
function setAttrs(text, st, pairs) {
  const out = [], add = [];
  for (const [key, value] of pairs) {
    const own = ownAttr(st, key);
    if (own) out.push({ at: own.value.location.start.offset, end: own.value.location.end.offset, text: valueText(value) });
    else add.push(`${key}=${valueText(value)}`);
  }
  if (add.length) out.push(addAttrs(text, st, add.join(', ')));
  return out;
}
function addAttrs(text, st, kv) {
  const a = attrSpan(text, st);
  if (a.open < 0) {
    let at = a.end;
    while (/\s/.test(text[at - 1])) at--;
    return { at, end: at, text: ` [${kv}]` };
  }
  let at = a.close;
  while (/\s/.test(text[at - 1])) at--;
  return { at, end: at, text: text[at - 1] === '[' ? kv : `, ${kv}` };
}
// Remove an attribute the statement sets, and its list if nothing is left in it. The other
// attributes keep the separators they were written with.
function removeAttr(text, st, key) {
  const own = ownAttr(st, key);
  if (!own) return null;
  const at = own.location.start.offset, end = own.location.end.offset;
  const open = text.lastIndexOf('[', at), close = text.indexOf(']', end);
  const before = text.slice(open + 1, at), after = text.slice(end, close);
  const head = before.replace(/[\s,;]*$/, ''), tail = after.replace(/^[\s,;]*/, '');
  if (!head.trim() && !tail.trim()) {
    let from = open;
    while (/[ \t]/.test(text[from - 1])) from--;
    return { at: from, end: close + 1, text: '' };
  }
  let inner;
  if (head.trim() && tail.trim()) inner = head + before.slice(head.length) + tail; // the separator written before it
  else if (head.trim()) inner = head + after.match(/\s*$/)[0];
  else inner = before.match(/^\s*/)[0] + tail;
  return { at: open + 1, end: close, text: inner };
}

// ---------- rewriting edge statements ----------

// Rewrites every edge statement without the pairs `dropPair` names and the nodes `dropNode(id, st)` names,
// and puts `extra(st)` (more statement texts) in place of each statement it touched. A node that
// loses its last mention in a container (or anywhere, at the top) keeps a bare mention there, so
// removing an edge never removes a node or moves it out of its container. (A line takes no nodes:
// one mentioned only in routes keeps its mention at the end of the graph. `gone`: as in appendTo.)
function rewriteEdges(doc, { dropPair = () => false, dropNode = () => false, extra = () => [], gone = new Set() }) {
  const { text } = doc;
  const plans = [];
  for (const st of doc.stmts) {
    if (st.kind !== 'edge') continue;
    const ends = st.ends.map((ids) => ids.filter((id) => !dropNode(id, st)));
    const pairs = pairsOf(st);
    const keptPairs = pairsOf({ ends }).filter(([a, b]) => !dropPair(a, b, st));
    if (keptPairs.length === pairs.length) continue;
    const attrs = attrsText(text, st);
    const whole = (i) => ends[i].length === st.ends[i].length;
    const tText = (i) => (whole(i) ? stopText(text, st, i) : ends[i].length === 1 ? idText(ends[i][0]) : `{${ends[i].map(idText).join(' ')}}`);
    // the stops from i to j as they are written, a single edge on one line
    const runText = (i, j) => {
      let out = tText(i);
      for (let k = i + 1; k <= j; k++) out += (j - i === 1 ? ' -> ' : gapText(text, st, k - 1)) + tText(k);
      return out + attrs;
    };
    const pieces = [];
    const linkKept = (i) => ends[i].length && ends[i + 1].length && pairsOf({ ends: [ends[i], ends[i + 1]] }).every(([a, b]) => !dropPair(a, b, st));
    const linkGone = (i) => pairsOf({ ends: [ends[i], ends[i + 1]] }).every(([a, b]) => dropPair(a, b, st));
    if (ends.every((_, i) => i === ends.length - 1 || linkKept(i) || linkGone(i))) {
      // whole links kept or dropped: the chain splits into runs of kept links
      let run = [];
      const flush = () => { if (run.length > 1) pieces.push(runText(run[0], run.at(-1))); run = []; };
      for (let i = 0; i < ends.length; i++) {
        if (!run.length) run.push(i);
        if (i < ends.length - 1 && linkKept(i)) run.push(i + 1);
        else flush();
      }
    } else {
      for (const [a, b] of keptPairs) pieces.push(`${idText(a)} -> ${idText(b)}${attrs}`);
    }
    pieces.push(...extra(st));
    plans.push({ st, pieces });
  }
  // bare mentions for nodes that would vanish from their container (or from the graph)
  const touched = new Set(plans.map((p) => p.st));
  const reparsed = new Map(plans.map((p) => [p.st, p.pieces.map((t) => scanPiece(t))]));
  const stillThere = (id, cluster) => doc.stmts.some((o) => (!cluster || o.body.chain.includes(cluster)) &&
    (touched.has(o) ? reparsed.get(o).some((ids) => ids.includes(id)) : mentions(o, id)));
  const loose = [];
  for (const p of plans) {
    const seen = new Set();
    for (const ids of p.st.ends) {
      for (const id of ids) {
        if (seen.has(id) || dropNode(id, p.st) || clusterBody(doc, id)) continue; // a container's box is no node
        seen.add(id);
        if (!stillThere(id, p.st.body.cluster)) {
          (p.st.body.line === null ? p.pieces : loose).push(idText(id));
          reparsed.get(p.st).push([id]);
        }
      }
    }
  }
  const out = plans.map(({ st, pieces }) => replaceStmt(text, st.s, pieces));
  if (loose.length) out.push(appendTo(text, doc.graph, loose, new Set([...gone, ...plans.filter((p) => !p.pieces.length).map((p) => p.st.s)])));
  return out;
}
// The node ids a statement text of ours mentions (we wrote it, so ids are its words or quoted).
function scanPiece(t) {
  const g = parse(`digraph x { ${t} }`).children[0].children[0];
  if (g.type === 'Node') return [g.id.value];
  return g.targets.flatMap((x) => (x.type === 'NodeRef' ? [x.id.value] : x.children.filter((c) => c.type === 'NodeRef').map((c) => c.id.value)));
}

// ---------- ops ----------

// The attributes a statement sets, as written (`key=value`), less those named.
const ownAttrsText = (doc, st, skip = []) => st.s.children
  .filter((c) => c.type === 'Attribute' && !skip.includes(c.key.value))
  .map((c) => doc.text.slice(c.location.start.offset, c.location.end.offset).replace(/[\s,;]+$/, ''));
const inchText = (px) => String(Math.round((px / 72) * 100) / 100);

// Where the label of a node or container is set, in text order: { st, attr }, st a statement as in
// doc.stmts (for a container: { s } of a `label = …` or `graph [label=…]` statement in its body).
function labelSetters(doc, id) {
  if (clusterBody(doc, id)) {
    const out = [];
    for (const b of doc.bodies) {
      if (b.node.type !== 'Subgraph' || b.node.id?.value !== id || b.cluster !== id) continue;
      for (const c of b.node.children) {
        if (c.type === 'Attribute' && c.key.value === 'label') out.push({ st: { s: c, body: b }, attr: c, alone: true });
        if (c.type === 'AttributeList' && c.kind === 'Graph') {
          const attr = c.children.filter((a) => a.type === 'Attribute' && a.key.value === 'label').at(-1);
          if (attr) out.push({ st: { s: c, body: b }, attr, alone: c.children.filter((a) => a.type === 'Attribute').length === 1 });
        }
      }
    }
    return out;
  }
  if (!known(doc, id)) throw new Error(`no node ${id}`);
  return doc.stmts.filter((st) => st.kind === 'node' && st.id === id && ownAttr(st, 'label'))
    .map((st) => ({ st, attr: ownAttr(st, 'label'), alone: st.s.children.filter((c) => c.type === 'Attribute').length === 1 }));
}
// Put a statement first in a body (the graph or a subgraph).
function prependTo(text, body, piece) {
  const n = body.node;
  const first = n.children[0];
  if (!first) return appendTo(text, body, piece);
  const open = text.indexOf('{', n.id?.location?.end.offset ?? n.location.start.offset);
  const at = first.location.start.offset;
  if (!text.slice(open, at).includes('\n')) return { at, end: at, text: `${piece}; ` };
  return { at, end: at, text: `${piece}\n${text.slice(lineStart(text, at), at)}` };
}

// The body to declare a node in that has no statement of its own: where it is mentioned first,
// routes aside.
const homeOf = (doc, id) => doc.stmts.find((st) => mentions(st, id) && st.body.line === null)?.body ?? doc.graph;

// The lines the edge gets by name (`lines`, set on it or as a default), not from a route.
const namedLines = (doc, from, to) => new Set(readDot(doc.text).edges
  .filter((e) => e.on === null && e.from === from && e.to === to).flatMap(linesOf));
// New edges of the line go into its subgraph: it has a route there, or no edges at all yet.
const hasRoute = (doc, line) => doc.bodies.some((b) => b.line === line)
  && (doc.stmts.some((st) => st.body.line === line) || !readDot(doc.text).edges.some((e) => linesOf(e).includes(line)));

const known = (doc, id) => doc.stmts.some((st) => mentions(st, id));
// The clusters a node is in, outermost first: those around its deepest mention.
const chainOf = (doc, id) => doc.stmts.filter((st) => mentions(st, id)).map((st) => st.body.chain)
  .reduce((a, b) => (b.length > a.length ? b : a), []);

// The body a cluster is written in (the first, if it is written in several places).
const clusterBody = (doc, id) => doc.bodies.find((b) => b.node.type === 'Subgraph' && b.node.id?.value === id && b.cluster === id);
const isPrefix = (a, b) => a.length <= b.length && a.every((x, i) => x === b[i]);
const commonChain = (a, b) => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return a.slice(0, i);
};
const bodyOf = (doc, chain) => (chain.length ? clusterBody(doc, chain.at(-1)) : doc.graph);

const OPS = {
  pos(doc, { id, x, y }) {
    const value = pointText([x, y]);
    const decl = doc.stmts.filter((st) => st.kind === 'node' && st.id === id);
    const withPos = decl.filter((st) => ownAttr(st, 'pos'));
    if (withPos.length) return [setAttr(doc.text, withPos.at(-1), 'pos', value)];
    if (decl.length) return [setAttr(doc.text, decl.find((st) => st.s.children.some((c) => c.type === 'Attribute')) ?? decl[0], 'pos', value)];
    if (!known(doc, id)) throw new Error(`no node ${id}`);
    return [appendTo(doc.text, homeOf(doc, id), `${idText(id)} [pos=${quote(value)}]`)];
  },

  // A statement that set nothing but the pos goes, unless it is what keeps the node in its
  // container (or in the graph): then it stays, bare.
  unpin(doc, { id }) {
    if (!known(doc, id)) throw new Error(`no node ${id}`);
    const withPos = doc.stmts.filter((st) => st.kind === 'node' && st.id === id && ownAttr(st, 'pos'));
    return withPos.map((st) => {
      const onlyPos = st.s.children.filter((c) => c.type === 'Attribute').length === 1;
      const cluster = st.body.cluster;
      const kept = doc.stmts.some((o) => o !== st && mentions(o, id) && (!cluster || o.body.chain.includes(cluster)));
      return onlyPos && kept ? replaceStmt(doc.text, st.s, []) : removeAttr(doc.text, st, 'pos');
    });
  },

  via(doc, { from, to, points }) {
    const list = edgeStmts(doc, from, to);
    if (!list.length) throw new Error(`no edge ${from}->${to}`);
    const value = points.map(pointText).join(' ');
    const setting = list.filter((st) => ownAttr(st, 'via'));
    if (setting.some((st) => !isSingle(st))) throw new Error(`edge ${from}->${to}: its via is set for several edges at once; edit it in the file`);
    if (setting.length) {
      // the last one wins in the file; the others go
      // a statement that only set the via goes with it, unless it is what puts the edge on its line
      const gone = new Set();
      const unset = (st) => {
        const others = list.some((o) => o !== st && !gone.has(o) && (st.body.line === null || o.body.line === st.body.line));
        if (!others || st.s.children.filter((c) => c.type === 'Attribute').length > 1) return removeAttr(doc.text, st, 'via');
        gone.add(st);
        return replaceStmt(doc.text, st.s, []);
      };
      const out = setting.slice(0, -1).map(unset);
      out.push(points.length ? setAttr(doc.text, setting.at(-1), 'via', value) : unset(setting.at(-1)));
      return out;
    }
    if (!points.length) return [];
    const own = list.filter(isSingle).at(-1);
    if (own) return [setAttr(doc.text, own, 'via', value)];
    // written only as part of a chain or group: a statement of its own, which adds the via
    return [afterStmt(doc.text, list.at(-1).s, `${idText(from)} -> ${idText(to)} [via=${quote(value)}]`)];
  },

  size(doc, { id, w, h }) {
    const pairs = [['width', { raw: inchText(w) }], ['height', { raw: inchText(h) }]];
    const decl = doc.stmts.filter((st) => st.kind === 'node' && st.id === id);
    const sized = decl.filter((st) => ownAttr(st, 'width') || ownAttr(st, 'height'));
    if (sized.length) return setAttrs(doc.text, sized.at(-1), pairs);
    if (decl.length) return setAttrs(doc.text, decl.find((st) => st.s.children.some((c) => c.type === 'Attribute')) ?? decl[0], pairs);
    if (!known(doc, id)) throw new Error(`no node ${id}`);
    return [appendTo(doc.text, homeOf(doc, id), `${idText(id)} [${pairs.map(([k, v]) => `${k}=${v.raw}`).join(', ')}]`)];
  },

  // Lines join and leave the edge in their routes, or in its `lines` if it names them (or if they
  // have no route). Joining goes first, so the edge and its ends are never gone in between.
  lines(doc, { from, to, lines }) {
    if (!lines?.length) throw new Error(`edge ${from}->${to} needs a line; remove the edge instead`);
    const list = edgeStmts(doc, from, to);
    if (!list.length) throw new Error(`no edge ${from}->${to}`);
    const routed = new Set(list.filter((st) => st.body.line !== null).map((st) => st.body.line));
    const named = namedLines(doc, from, to);
    const add = lines.filter((l) => !routed.has(l) && !named.has(l));
    const join = named.size ? [] : add.filter((l) => hasRoute(doc, l));
    if (!routed.size && !join.length) return OPS._named(doc, { from, to, lines });
    const want = lines.filter((l) => named.has(l) || (add.includes(l) && !join.includes(l)));
    return {
      ops: [
        ...join.map((line) => ({ op: '_join', from, to, line })),
        ...(want.length !== named.size || want.some((l) => !named.has(l)) ? [{ op: '_named', from, to, lines: want }] : []),
        ...[...routed].filter((l) => !lines.includes(l)).map((line) => ({ op: '_leave', from, to, line })),
      ],
    };
  },
  // The line's route gets the edge.
  _join(doc, { from, to, line }) {
    const body = doc.bodies.find((b) => b.line === line);
    const piece = `${idText(from)} -> ${idText(to)}`;
    const L = layoutOf(doc.text, body.node);
    // a line on one line of the file, without a route yet: the route goes on a line of its own
    if (L.own && !doc.text.slice(L.start, L.end).includes('\n') && !doc.stmts.some((st) => st.body === body)) {
      const close = doc.text.lastIndexOf('}', L.end);
      const at = doc.text.slice(0, close).trimEnd().length;
      return [{ at, end: close, text: `\n${L.indent}  ${piece}\n${L.indent}` }];
    }
    return { ops: [{ op: '_append', from, to, line }, { op: '_chain', from, to, line }] };
  },
  _append(doc, { from, to, line }) {
    return [appendTo(doc.text, doc.bodies.find((b) => b.line === line), `${idText(from)} -> ${idText(to)}`)];
  },
  // An edge that stands alone in a route goes on the end of a chain that ends where it starts, or on
  // the start of one that starts where it ends; if there are both, they become one chain. One the
  // route has already goes. Statements that set attributes stay as they are.
  // (oneLine: it was cut from a chain on one line, so it goes back into one)
  _chain(doc, { from, to, line, oneLine = false }) {
    const { text } = doc;
    const route = doc.stmts.filter((st) => st.body.line === line);
    const plain = (st) => !st.s.children.some((c) => c.type === 'Attribute');
    const s = route.filter((st) => plain(st) && isSingle(st) && pairsOf(st).some(isPair(from, to))).at(-1);
    if (!s) return [];
    if (route.some((st) => st !== s && pairsOf(st).some(isPair(from, to)))) return [replaceStmt(text, s.s, [])];
    // `edge [...]` in the line applies from where it is written: nothing moves across it
    if (s.body.node.children.some((c) => c.type === 'AttributeList' && c.kind === 'Edge')) return [];
    const endId = (st, i) => (st.s.targets.at(i).type === 'NodeRef' ? st.ends.at(i)[0] : null);
    const others = route.filter((st) => st !== s && plain(st));
    const before = others.filter((st) => endId(st, -1) === from).at(-1);
    const after = others.find((st) => st !== before && endId(st, 0) === to);
    if (!before && !after) return [];
    // the chain that grows, and what goes on it; the comments after both go after the new chain, if
    // nothing else is there
    const grows = before ?? after, L = layoutOf(text, grows.s);
    const indent = oneLine || isFlat(text, grows) ? null : L.indent;
    const last = before && after ? after : s;
    const comment = L.own && !L.semi ? commentOf(text, last.s) : '';
    const gone = [s, ...(before && after ? [after] : [])].map((st) => (st === last && comment ? dropLines(text, st.s) : replaceStmt(text, st.s, [])));
    if (!before) return [replaceStmt(text, s.s, []), { at: L.start, end: chainEnd(text, after), text: idText(from) + arrowAfter(false, indent) + chainText(text, after, indent) }];
    const own = commentOf(text, before.s);
    return [...gone, {
      at: L.start,
      end: own ? L.eol : chainEnd(text, before),
      text: chainText(text, before, indent) + arrowAfter(false, indent) + (after ? chainText(text, after, indent) : idText(to)) + own + comment,
    }];
  },
  // The line's route loses the edge. A label or via only the route set stays with the edge.
  _leave(doc, { from, to, line }) {
    const list = edgeStmts(doc, from, to);
    const here = list.filter((st) => st.body.line === line), rest = list.filter((st) => st.body.line !== line);
    const out = rewriteEdges(doc, { dropPair: (a, b, st) => a === from && b === to && here.includes(st) });
    const kept = new Map();
    for (const st of here) {
      for (const c of st.s.children) {
        if (c.type !== 'Attribute' || rest.some((o) => ownAttr(o, c.key.value))) continue;
        kept.set(c.key.value, doc.text.slice(c.location.start.offset, c.location.end.offset).replace(/[\s,;]+$/, ''));
      }
    }
    if (!kept.size) return out;
    const kv = [...kept.values()].join(', ');
    const own = rest.filter(isSingle).at(-1);
    out.push(own ? addAttrs(doc.text, own, kv) : afterStmt(doc.text, rest.at(-1).s, `${idText(from)} -> ${idText(to)} [${kv}]`));
    return out;
  },
  // The lines the edge names. They go on the last statement of the edge alone (or on one of its
  // own, after the last statement); other statements of the edge lose theirs. A chain or group that
  // set lines for it drops the edge, and gives it back on its own with its other attributes, if it
  // had any. None: only routes run along it.
  _named(doc, { from, to, lines }) {
    const list = edgeStmts(doc, from, to).filter((st) => st.body.line === null);
    const value = lines.join(' ');
    const pair = `${idText(from)} -> ${idText(to)}`;
    if (!list.length) return [appendTo(doc.text, doc.graph, `${pair} [lines=${quote(value)}]`)];
    const target = lines.length ? list.filter(isSingle).at(-1) ?? null : null;
    const multi = list.filter((st) => (!lines.length || !isSingle(st)) && ownAttr(st, 'lines'));
    const out = [];
    for (const st of list) if (!multi.includes(st) && st !== target && ownAttr(st, 'lines')) out.push(removeAttr(doc.text, st, 'lines'));
    if (target) out.push(setAttr(doc.text, target, 'lines', value));
    if (multi.length) {
      out.push(...rewriteEdges(doc, {
        dropPair: (a, b, st) => a === from && b === to && multi.includes(st),
        extra: (st) => {
          if (!multi.includes(st)) return [];
          const attrs = ownAttrsText(doc, st, ['lines']);
          if (lines.length && !target && st === multi.at(-1)) attrs.unshift(`lines=${quote(value)}`);
          return attrs.length ? [`${pair} [${attrs.join(', ')}]`] : [];
        },
      }));
    } else if (lines.length && !target) {
      out.push(afterStmt(doc.text, list.at(-1).s, `${pair} [lines=${quote(value)}]`));
    }
    return out;
  },

  addNode(doc, { id, x, y, label, shape, group }) {
    if (known(doc, id)) throw new Error(`there is a node ${id} already`);
    const body = group ? doc.bodies.find((b) => b.cluster === group && b.node.id?.value === group) : doc.graph;
    if (!body) throw new Error(`no container ${group}`);
    const attrs = [];
    // a note whose text uses <b> <i> <u> <s> <br/> <font color>: an HTML-like label (rich.mjs)
    if (label !== undefined && label !== id) attrs.push(`label=${shape === 'note' && hasRichTags(label) ? `<${toHtml(label)}>` : quote(label)}`);
    if (shape && shape !== 'box') attrs.push(`shape=${shape}`);
    if (x != null && y != null) attrs.push(`pos=${quote(pointText([x, y]))}`);
    return [appendTo(doc.text, body, `${idText(id)}${attrs.length ? ` [${attrs.join(', ')}]` : ''}`)];
  },

  removeNode(doc, { id }) {
    if (!known(doc, id)) throw new Error(`no node ${id}`);
    const own = doc.stmts.filter((st) => st.kind === 'node' && st.id === id);
    return [...own.map((st) => replaceStmt(doc.text, st.s, [])), ...rewriteEdges(doc, { dropNode: (n) => n === id, gone: new Set(own.map((st) => st.s)) })];
  },

  addEdge(doc, { from, to, lines = [] }) {
    const join = lines.filter((l) => hasRoute(doc, l)), named = lines.filter((l) => !join.includes(l));
    if (join.length) {
      return { ops: [...join.map((line) => ({ op: '_join', from, to, line })), ...(named.length ? [{ op: 'addEdge', from, to, lines: named }] : [])] };
    }
    const attrs = lines.length ? ` [lines=${quote(lines.join(' '))}]` : '';
    return [appendTo(doc.text, doc.graph, `${idText(from)} -> ${idText(to)}${attrs}`)];
  },

  removeEdge(doc, { from, to }) {
    if (!edgeStmts(doc, from, to).length) throw new Error(`no edge ${from}->${to}`);
    return rewriteEdges(doc, { dropPair: (a, b) => a === from && b === to });
  },

  moveEdge(doc, { from, to, newFrom = from, newTo = to }) {
    const list = edgeStmts(doc, from, to);
    if (!list.length) throw new Error(`no edge ${from}->${to}`);
    if (newFrom === from && newTo === to) return [];
    const routed = new Set(list.filter((st) => st.body.line !== null).map((st) => st.body.line));
    const oneLine = (line) => list.some((st) => st.body.line === line && st.ends.length > 2 && isFlat(doc.text, st));
    return { ops: [{ op: '_moveEdge', from, to, newFrom, newTo }, ...[...routed].map((line) => ({ op: '_chain', from: newFrom, to: newTo, line, oneLine: oneLine(line) }))] };
  },
  _moveEdge(doc, { from, to, newFrom, newTo }) {
    const list = new Set(edgeStmts(doc, from, to));
    // each statement that has the edge loses it and gets it back, with its own attributes, as a
    // statement of its own with the new ends; an end that stays is written as it was
    const end = (st, i, id) => {
      const t = st.s.targets.length === 2 ? st.s.targets[i] : null;
      return t?.type === 'NodeRef' && t.id.value === id ? doc.text.slice(t.location.start.offset, t.location.end.offset).trim() : idText(id);
    };
    // A statement in a container makes both its ends members: the edge stays there only if the
    // new ends are in that container already, else it goes to the top of the graph.
    const fits = (st) => !st.body.cluster || [newFrom, newTo].every((id) => chainOf(doc, id).includes(st.body.cluster));
    const outside = [];
    const out = rewriteEdges(doc, {
      dropPair: (a, b) => a === from && b === to,
      extra: (st) => {
        if (!list.has(st)) return [];
        const piece = `${end(st, 0, newFrom)} -> ${end(st, 1, newTo)}${attrsText(doc.text, st)}`;
        if (fits(st)) return [piece];
        outside.push(piece);
        return [];
      },
    });
    if (outside.length) out.push(appendTo(doc.text, doc.graph, outside));
    return out;
  },

  // An empty container, at the end of `parent` (or of the graph).
  addGroup(doc, { id, label, parent = null }) {
    if (clusterBody(doc, id) || known(doc, id)) throw new Error(`there is a ${id} already`);
    if (!String(id).startsWith('cluster')) throw new Error(`a container id starts with "cluster": ${id}`);
    const body = parent ? clusterBody(doc, parent) : doc.graph;
    if (!body) throw new Error(`no container ${parent}`);
    const head = `subgraph ${idText(id)} {`;
    const lab = label != null ? `label = ${quote(label)}` : null;
    return [appendTo(doc.text, body, (indent) => (indent == null ? `${head}${lab ? ` ${lab}` : ''} }`
      : `${head}${lab ? `\n${indent}  ${lab}` : ''}\n${indent}}`))];
  },

  group(doc, { id, label, ids, parent = null }) {
    const cid = String(id).startsWith('cluster') ? id : `cluster_${id}`;
    return { ops: [{ op: 'addGroup', id: cid, label, parent }, { op: 'moveTo', ids, group: cid }] };
  },

  // Every node statement of a node goes to the new container; its edges written in bodies outside
  // the new container's chain leave them, for the deepest container both ends share. The other
  // ends keep a mention where they were.
  moveTo(doc, { ids, group = null }) {
    const target = group ? clusterBody(doc, group) : doc.graph;
    if (!target) throw new Error(`no container ${group}`);
    const to = target.chain;
    for (const id of ids) if (!known(doc, id) || clusterBody(doc, id)) throw new Error(`no node ${id}`);
    // a note goes with the node it is attached to
    const moved = new Set(ids);
    const flow = readDot(doc.text);
    const notes = new Set(flow.nodes.filter((n) => n.attrs.shape === 'note').map((n) => n.id));
    for (const { from, to: t } of flow.edges) {
      if (moved.has(from) && notes.has(t) && !notes.has(from)) moved.add(t);
      if (moved.has(t) && notes.has(from) && !notes.has(t)) moved.add(from);
    }
    const left = new Map();
    for (const id of moved) {
      const chain = chainOf(doc, id);
      if (chain.length === to.length && isPrefix(chain, to)) moved.delete(id);
      else left.set(id, chain.at(-1) ?? null);
    }
    if (!moved.size) return [];
    const bad = (body) => !isPrefix(body.chain, to);
    const out = [], gone = new Set(), nodes = [], edges = [];
    for (const st of doc.stmts) {
      if (st.kind !== 'node' || !moved.has(st.id) || st.body.cluster === group) continue;
      const L = layoutOf(doc.text, st.s);
      nodes.push(doc.text.slice(L.start, L.end));
      gone.add(st.s);
      out.push(replaceStmt(doc.text, st.s, []));
    }
    const drop = (id, st) => moved.has(id) && bad(st.body);
    const endChain = (id) => {
      if (moved.has(id)) return to;
      const box = clusterBody(doc, id); // an edge to a container's box
      return box ? box.chain.slice(0, -1) : chainOf(doc, id);
    };
    for (const st of doc.stmts) {
      if (st.kind !== 'edge' || !bad(st.body)) continue;
      const attrs = attrsText(doc.text, st);
      for (const [a, b] of pairsOf(st)) {
        if (drop(a, st) || drop(b, st)) edges.push({ body: bodyOf(doc, commonChain(endChain(a), endChain(b))), piece: `${idText(a)} -> ${idText(b)}${attrs}` });
      }
    }
    out.push(...rewriteEdges(doc, { dropNode: drop }));
    // a node mentioned nowhere in its new container yet gets a bare mention there
    const bare = [];
    if (group) {
      const there = [...nodes, ...edges.filter((e) => e.body === target).map((e) => e.piece)].map(scanPiece);
      for (const id of moved) {
        if (doc.stmts.some((st) => st.body.cluster === group && !gone.has(st.s) && mentions(st, id)) || there.some((x) => x.includes(id))) continue;
        bare.push(idText(id));
      }
    }
    const adds = new Map([[target, [...nodes, ...bare]]]);
    for (const { body, piece } of edges) adds.set(body, [...(adds.get(body) ?? []), piece]);
    for (const [body, pieces] of adds) if (pieces.length) out.push(appendTo(doc.text, body, pieces, gone));
    return out;
  },

  // The last setting of the label gets the text; earlier ones go (a statement that set only the
  // label goes too, unless it is what keeps the node in its container).
  label(doc, { id, text }) {
    const group = !!clusterBody(doc, id);
    const setters = labelSetters(doc, id);
    const flow = readDot(doc.text);
    const note = !group && flow.nodes.find((n) => n.id === id)?.attrs.shape === 'note';
    const value = note && hasRichTags(text) ? { raw: `<${toHtml(text)}>` } : { raw: quote(text) };
    const out = setters.slice(0, -1).map(({ st, alone }) => {
      if (group) return alone ? replaceStmt(doc.text, st.s, []) : removeAttr(doc.text, st, 'label');
      const cluster = st.body.cluster;
      const kept = doc.stmts.some((o) => o !== st && mentions(o, id) && (!cluster || o.body.chain.includes(cluster)));
      return alone && kept ? replaceStmt(doc.text, st.s, []) : removeAttr(doc.text, st, 'label');
    });
    const last = setters.at(-1);
    if (last) {
      const v = last.attr.value.location;
      out.push({ at: v.start.offset, end: v.end.offset, text: value.raw });
    } else if (group) {
      out.push(prependTo(doc.text, clusterBody(doc, id), `label = ${value.raw}`));
    } else {
      const decl = doc.stmts.filter((st) => st.kind === 'node' && st.id === id);
      if (decl.length) out.push(setAttr(doc.text, decl.find((st) => st.s.children.some((c) => c.type === 'Attribute')) ?? decl[0], 'label', value));
      else out.push(appendTo(doc.text, homeOf(doc, id), `${idText(id)} [label=${value.raw}]`));
    }
    return out;
  },

  // Edges to or from the container's box go (it is no box any more), then the container itself.
  // deep: everything in it goes too (_dropDeep).
  removeGroup(doc, { id, deep = false }) {
    if (!clusterBody(doc, id)) throw new Error(`no container ${id}`);
    if (deep) return { ops: [{ op: '_dropDeep', id }] };
    return { ops: [{ op: '_dropBox', id }, { op: '_unwrap', id }] };
  },
  // The container's blocks go whole (nested containers, comments and all). Members are the nodes
  // whose deepest mention is in it or in a container nested in it; their statements elsewhere go,
  // with notes attached to nothing but members, and every edge statement outside loses the edges
  // to or from a member or one of the containers' boxes.
  _dropDeep(doc, { id }) {
    const clusters = new Set(doc.bodies.filter((b) => b.chain.includes(id)).map((b) => b.cluster));
    const inside = (body) => body.chain.some((c) => clusters.has(c));
    const gone = new Set();
    for (const st of doc.stmts) {
      for (const n of st.kind === 'node' ? [st.id] : st.ends.flat()) {
        if (!clusters.has(n) && chainOf(doc, n).some((c) => clusters.has(c))) gone.add(n);
      }
    }
    const flow = readDot(doc.text);
    const notes = new Set(flow.nodes.filter((n) => n.attrs.shape === 'note').map((n) => n.id));
    for (const note of notes) {
      const to = flow.edges.flatMap((e) => (e.from === note ? [e.to] : e.to === note ? [e.from] : [])).filter((n) => !notes.has(n));
      if (to.length && to.every((n) => gone.has(n))) gone.add(note);
    }
    // the outermost blocks of these containers
    const blocks = doc.bodies.filter((b) => b.node.type === 'Subgraph' && clusters.has(b.cluster) && b.node.id?.value === b.cluster &&
      !b.chain.slice(0, -1).some((c) => clusters.has(c)));
    const out = blocks.map((b) => replaceStmt(doc.text, b.node, []));
    const rest = { ...doc, stmts: doc.stmts.filter((st) => !inside(st.body)) };
    const own = rest.stmts.filter((st) => st.kind === 'node' && gone.has(st.id));
    out.push(...own.map((st) => replaceStmt(doc.text, st.s, [])));
    out.push(...rewriteEdges(rest, { dropNode: (n) => gone.has(n) || clusters.has(n), gone: new Set([...blocks.map((b) => b.node), ...own.map((st) => st.s)]) }));
    return out;
  },
  _dropBox(doc, { id }) {
    return rewriteEdges(doc, { dropNode: (n) => n === id });
  },
  // The cluster's statements are written in its parent, one indent less; its own attributes go.
  // If it sets node or edge defaults, it stays as an anonymous subgraph, so they keep their scope.
  _unwrap(doc, { id }) {
    const { text } = doc;
    return doc.bodies.filter((b) => b.node.type === 'Subgraph' && b.node.id?.value === id).flatMap(({ node: n }) => {
      const own = n.children.filter((c) => c.type === 'Attribute' || (c.type === 'AttributeList' && c.kind === 'Graph'));
      const removals = own.map((c) => replaceStmt(text, c, []));
      const open = text.indexOf('{', n.id.location.end.offset);
      if (n.children.some((c) => c.type === 'AttributeList' && c.kind !== 'Graph')) {
        return [...removals, { at: n.id.location.start.offset, end: open, text: '' }];
      }
      let close = n.location.end.offset;
      while (text[close - 1] !== '}') close--;
      close--;
      const L = layoutOf(text, n);
      const cut = apply(text, removals);
      const inner = cut.slice(open + 1, close - (text.length - cut.length));
      if (!inner.trim()) return [replaceStmt(text, n, [])];
      if (!inner.includes('\n')) return [{ at: L.start, end: close + 1, text: inner.trim() }];
      const lines = inner.split('\n');
      const first = lines.shift().trim();
      if (!lines.at(-1).trim()) lines.pop();
      const ind = (l) => l.match(/^[ \t]*/)[0].length;
      const step = Math.max(0, Math.min(...lines.filter((l) => l.trim()).map(ind)) - L.indent.length);
      const body = lines.map((l) => (l.trim() ? l.slice(Math.min(step, ind(l))) : ''));
      if (first) body.unshift(L.indent + first);
      return [{ at: L.start, end: close + 1, text: body.join('\n').replace(/^[ \t]*/, '') }];
    });
  },
};

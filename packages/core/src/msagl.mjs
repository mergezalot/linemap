// MSAGL (Microsoft's Automatic Graph Layout, pure JS, bundled into vendor/msagl.mjs on install
// by scripts/build-msagl.mjs), for its layered layout (place.mjs).
import {
  GeomEdge, Point, layoutGeomGraph, SugiyamaLayoutSettings, LayerDirectionEnum, EdgeRoutingMode,
  Size, Graph, Node, Edge, GeomGraph, GeomNode, CurveFactory,
} from '../vendor/msagl.mjs';

// MSAGL's layered (Sugiyama) layout of the whole flow: boxes in layers from top to bottom,
// containers laid out first and then placed as one box in their parent, so
// nothing overlaps. MSAGL's y points up; positions come back with y down. No edges are routed.
//   items   [{ id, w, h, group }]
//   groups  [{ id, parent, margin, title }]  margin: free space kept inside a container's border,
//           title: height of its title band
//   links   [[id, id]]  item or container ids
//   sep     distance between neighbouring boxes, and between layers
// Returns Map id -> {x, y}, centres of the items.
export function layeredLayout({ items, groups, links, sep }) {
  const root = new GeomGraph(new Graph('__root__'));
  const geom = new Map();
  const parentOf = (id) => (id ? geom.get(id) : root);
  const sorted = [];
  const visit = (g) => { if (!sorted.includes(g)) { if (g.parent) visit(groups.find((p) => p.id === g.parent)); sorted.push(g); } };
  groups.forEach(visit);
  for (const g of sorted) {
    const sub = new Graph(g.id);
    parentOf(g.parent).graph.addNode(sub);
    const gg = new GeomGraph(sub);
    gg.labelSize = new Size(0, g.title);
    gg.margins = { left: g.margin, right: g.margin, top: g.margin, bottom: g.margin };
    geom.set(g.id, gg);
  }
  for (const n of items) {
    const node = new Node(n.id);
    parentOf(n.group).graph.addNode(node);
    const gn = new GeomNode(node);
    gn.boundaryCurve = CurveFactory.mkRectangleWithRoundedCorners(n.w, n.h, 0, 0, new Point(0, 0));
    geom.set(n.id, gn);
  }
  for (const [a, b] of links) new GeomEdge(new Edge(geom.get(a).node ?? geom.get(a).graph, geom.get(b).node ?? geom.get(b).graph));
  const settings = new SugiyamaLayoutSettings();
  settings.layerDirection = LayerDirectionEnum.TB;
  settings.commonSettings.NodeSeparation = sep;
  settings.LayerSeparation = sep;
  settings.commonSettings.edgeRoutingSettings.EdgeRoutingMode = EdgeRoutingMode.None;
  root.layoutSettings = settings;
  layoutGeomGraph(root);
  return new Map(items.map((n) => { const c = geom.get(n.id).center; return [n.id, { x: c.x, y: -c.y }]; }));
}

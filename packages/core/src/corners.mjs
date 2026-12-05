// Where edges meet a diamond: at one of its four corners, the one facing where the edge heads.
// Shared by both routers (msagl.mjs, octi.mjs).

// Which diamond corner each end uses: the one facing where it heads. With `exclusive` each one
// gets its own corner, so the branches of a decision never share one.
export const CORNERS = [[0, -0.5], [0.5, 0], [0, 0.5], [-0.5, 0]]; // top, right, bottom, left (fractions of w, h)
export function diamondCorners(n, ends) {
  const taken = new Set();
  const out = new Map();
  // ends with the clearest preference choose first
  const ranked = ends.map((end) => {
    const dx = end.toward.x - n.x, dy = end.toward.y - n.y;
    const len = Math.hypot(dx, dy) || 1;
    const scores = CORNERS.map(([fx, fy]) => (fx * 2 * dx + fy * 2 * dy) / len);
    const order = [...scores.keys()].sort((i, j) => scores[j] - scores[i]);
    return { end, order, margin: scores[order[0]] - scores[order[1]] };
  }).sort((p, q) => q.margin - p.margin);
  for (const { end, order } of ranked) {
    const i = n.exclusive ? order.find((k) => !taken.has(k)) ?? order[0] : order[0];
    taken.add(i);
    out.set(end, i);
  }
  return out;
}

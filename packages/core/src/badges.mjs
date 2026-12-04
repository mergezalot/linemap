// Spots for note badges: render's `noteIcons` draws each note that layout left out
// (`notes: 'hide'`) as a small icon on what the note belongs to. The spot is fixed, not laid out:
// the badge is drawn over whatever is there (half-transparent, see theme.mjs) and nothing in
// placement or routing knows about it.
//   a box (and a cylinder, queue, through box): inside its top right corner
//   a diamond: on the middle of its upper right side
//   a person: on the right of its chest
//   no node: inside the top right corner of its container, or of the map

// A node with a link (render's `linkIcons`) has its link badge in that spot, outermost; a note
// badge on it then goes beside it, to its left, the same INSET apart.

export const BADGE = 22;  // the badge's width and height
const INSET = 7;          // between the badge and the corner it sits in

// the spot on a node: n laid out
export function nodeBadgeAt(n) {
  if (n.shape === 'diamond') return { x: n.x + n.w / 4, y: n.y - n.h / 4 };
  if (n.shape === 'person') return { x: n.x + n.w * 0.2, y: n.y + n.h * 0.25 };
  return { x: n.x + n.w / 2 - INSET - BADGE / 2, y: n.y - n.h / 2 + INSET + BADGE / 2 };
}

// note: a hidden note; model: laid out; groups: render's container rectangles; map: the
// drawing's extent; linked: the ids of the nodes with a link badge. Returns the badge's centre.
export function badgeAt(note, model, groups, map, linked = new Set()) {
  const n = note.attach ? model.items.get(note.attach) : null;
  if (n) {
    const c = nodeBadgeAt(n);
    return linked.has(n.id) ? { x: c.x - BADGE - INSET, y: c.y } : c;
  }
  const r = groups.get(note.group) ?? map;
  return { x: r.x1 - INSET - BADGE / 2, y: r.y0 + INSET + BADGE / 2 };
}

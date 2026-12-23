// How the 8-direction router (splines=octilinear) weighs its choices. A file sets these with the
// attributes of the same name; the layout options do the same.
//   pull     0 to 50 (%): how much less a step costs on a corridor that other routes already run
//            on (whatever boxes they join) than on its own. 0: every route takes its own shortest
//            way, sharing a corridor only where that is as short; more: routes join corridors
//            that go their way and leave them late, so their lines run as one bundle.
//   exits    the directions lines may leave and enter a plain box in: 'ortho', the 4 straight out
//            of its sides; 'octilinear', 8, at 45 degrees out of its corners as well.
export const EXITS = ['ortho', 'octilinear'];
export const DEFAULT_ROUTING = { pull: 30, exits: 'ortho' };
export const PULL_MAX = 50;

// A pull, as written (a number, or text such as "25" or "25%").
export function checkPull(v, what) {
  const n = typeof v === 'number' ? v : /^\d+(\.\d+)?%?$/.test(String(v).trim()) ? parseFloat(v) : NaN;
  if (!(n >= 0 && n <= PULL_MAX)) throw new Error(`${what}: pull must be a number from 0 to ${PULL_MAX}, not "${v}"`);
  return n;
}
export function checkExits(v, what) {
  if (!EXITS.includes(v)) throw new Error(`${what}: exits must be ${EXITS.join(' or ')}, not "${v}"`);
  return v;
}

// The settings `base`, changed by `pull` and `exits` where given; `what` names their source in errors.
export const routingOf = ({ pull, exits }, what, base = DEFAULT_ROUTING) => ({
  pull: pull === undefined ? base.pull : checkPull(pull, what),
  exits: exits === undefined ? base.exits : checkExits(exits, what),
});

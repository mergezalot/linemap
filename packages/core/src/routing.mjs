// How the 45-degree router (splines=octilinear) weighs its choices: named presets, and the
// settings they stand for. A file names a preset with `routing` and may change single settings
// with their own attributes; the layout options do the same.
//   pull     0 to 50 (%): how much less a step costs on a corridor that other routes already run
//            on (whatever boxes they join) than on its own. 0: every route takes its own shortest
//            way, sharing a corridor only where that is as short; more: routes join corridors
//            that go their way and leave them late, so their lines run as one bundle.
//   corners  a line may also leave or enter a plain box at a corner, at 45 degrees.
export const ROUTINGS = {
  balanced: { pull: 30, corners: false },
  transit: { pull: 50, corners: true },
  direct: { pull: 0, corners: false },
};
export const DEFAULT_ROUTING = 'balanced';
export const PULL_MAX = 50;

const names = () => Object.keys(ROUTINGS).join(', ');

export function checkRouting(v, what) {
  if (!Object.hasOwn(ROUTINGS, v)) throw new Error(`${what}: routing must be one of ${names()}, not "${v}"`);
  return v;
}
// A pull, as written (a number, or text such as "25" or "25%").
export function checkPull(v, what) {
  const n = typeof v === 'number' ? v : /^\d+(\.\d+)?%?$/.test(String(v).trim()) ? parseFloat(v) : NaN;
  if (!(n >= 0 && n <= PULL_MAX)) throw new Error(`${what}: pull must be a number from 0 to ${PULL_MAX}, not "${v}"`);
  return n;
}
export function checkCorners(v, what) {
  if (v === true || v === false) return v;
  if (v === 'true' || v === 'false') return v === 'true';
  throw new Error(`${what}: corners must be true or false, not "${v}"`);
}

// The settings of preset `name`, changed by `pull` and `corners` where given.
export function routingOf(name = DEFAULT_ROUTING, { pull, corners } = {}) {
  const r = ROUTINGS[name];
  return { name, pull: pull ?? r.pull, corners: corners ?? r.corners };
}

// The preset whose settings these are, or null (changed by hand).
export const presetOf = (r) => Object.keys(ROUTINGS).find((k) => ROUTINGS[k].pull === r.pull && ROUTINGS[k].corners === r.corners) ?? null;

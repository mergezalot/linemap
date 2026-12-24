// The view settings that change the drawing: hidden lines, lines through nodes, the theme, notes and
// line labels off, how lines are routed. Their names and defaults are those of a link (link.mjs).

// The theme, notes and labels are the reader's own habit, kept from visit to visit: where a link
// does not name them, they are those of `own`.
export const fillIn = (settings, own) => ({ ...settings, theme: settings.theme ?? own.theme, notes: settings.notes ?? own.notes, labels: settings.labels ?? own.labels });

// One settings object, replaced (never mutated) on every change, and one change event.
export function createState(initial) {
  let settings = initial;
  const listeners = new Set();
  return {
    get: () => settings,
    set(patch) {
      settings = { ...settings, ...patch };
      for (const fn of listeners) fn(settings);
    },
    onChange(fn) { listeners.add(fn); },
  };
}

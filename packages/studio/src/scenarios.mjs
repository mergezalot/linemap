// The scenarios of the flow as an HTML panel above the legend: one row each (its label, and a stripe
// in the colour of each line in it). Hover = focus its lines, as in the legend; click = select it, or
// drop it again. The one selected is open: its description is under its label. Hidden for a flow
// without scenarios.
import { esc } from './tooltip.mjs';

const MAX_STRIPES = 8;

export function createScenarios({ el, onPick, onHover, collapsed = false }) {
  el.innerHTML = `
    <div class="lg-head">
      <button class="lg-title" title="Show or hide the scenarios">
        <svg class="icon small"><use href="#i-chevron"/></svg>Scenarios <span class="count"></span>
      </button>
    </div>
    <ul role="list"></ul>`;
  const list = el.querySelector('ul');
  const title = el.querySelector('.lg-title');
  function collapse(on) {
    el.classList.toggle('collapsed', on);
    title.setAttribute('aria-expanded', String(!on));
  }
  collapse(collapsed);
  title.addEventListener('click', () => collapse(!el.classList.contains('collapsed')));

  let scenarios = [];
  const at = (e) => { const li = e.target.closest('li'); return li ? scenarios[[...list.children].indexOf(li)] : null; };
  list.addEventListener('click', (e) => { if (e.target.closest('button')) onPick(at(e).id); });
  let hovered = null;
  const hover = (s) => { if (s !== hovered) { hovered = s; onHover(s ? s.lines : null); } };
  list.addEventListener('pointerover', (e) => hover(at(e)));
  list.addEventListener('pointerleave', () => hover(null));

  return {
    // next: model.scenarios; lines: model.lines; current: the id of the one selected, or null
    update(next, lines, current) {
      scenarios = next;
      hovered = null;
      const colors = new Map(lines.map((l) => [l.id, l.color]));
      el.querySelector('.count').textContent = String(next.length);
      const focus = list.contains(document.activeElement) ? [...list.querySelectorAll('button')].indexOf(document.activeElement) : -1;
      list.innerHTML = next.map((s) => `<li data-scenario="${esc(s.id)}"${s.id === current ? ' class="on"' : ''}>` +
        `<button aria-pressed="${s.id === current}"><span class="lb">${esc(s.label)}</span>` +
        `<span class="stripes" aria-hidden="true">${s.lines.slice(0, MAX_STRIPES).map((id) => `<i style="background:${esc(colors.get(id))}"></i>`).join('')}</span></button>` +
        `${s.id === current && s.description ? `<p>${esc(s.description)}</p>` : ''}</li>`).join('');
      if (focus >= 0) list.querySelectorAll('button')[focus]?.focus();
      el.hidden = !next.length;
    },
    // opened, with the one selected in sight (a link selected it)
    reveal() { collapse(false); list.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); },
    hide() { el.hidden = true; },
  };
}

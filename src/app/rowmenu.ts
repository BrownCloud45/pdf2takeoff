// Right-click a row in the Quantities panel: its measurements' colour, the
// formula that adjusts their quantities, and the layer they are on.

import { state, emit, type Markup } from './state';
import { groupKey } from './table';
import { colorPicker, setColor, setFormula } from './itemstyle';
import { formulaOf } from '../engine/export';
import { cleanFormula } from '../engine/formula';
import { knownLayers, layerOf, layerName, isVisibleLayer, DEFAULT_LAYER } from './layers';
import { syncUpsertMarkup } from './session';
import { closeMenus } from './chrome';
import { showHint } from './tools';

let menu: HTMLElement;

function close(): void {
  menu.classList.add('hidden');
}

/** The row's measurements: the ones it totals, so nothing on a hidden layer. */
const rowMarkups = (key: string) => state.markups.filter((m) => groupKey(m) === key && isVisibleLayer(m));

function assign(key: string, layer: string): void {
  const items = rowMarkups(key);
  close();
  if (!items.length) return;
  for (const m of items) {
    if (layer === DEFAULT_LAYER) delete m.layer;
    else m.layer = layer;
    syncUpsertMarkup(m);
  }
  emit();
  const hidden = isVisibleLayer({ layer }) ? '' : ' That layer is hidden: show it under Library, Layers.';
  showHint(`${items[0].label}: ${items.length} measurement${items.length === 1 ? '' : 's'} moved to "${layer}".${hidden}`);
}

/** Change every measurement in the row. */
function change(key: string, edit: (m: Markup) => void): number {
  const items = rowMarkups(key);
  for (const m of items) {
    edit(m);
    syncUpsertMarkup(m);
  }
  emit();
  return items.length;
}

function heading(text: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'item-head';
  el.textContent = text;
  return el;
}

/** The formula field; angles and notes have no quantity to adjust. */
function formulaForm(key: string, items: Markup[]): HTMLElement[] {
  if (items[0].type === 'angle' || items[0].type === 'note') return [];
  const form = document.createElement('form');
  form.className = 'lib-add';
  form.innerHTML = '<input type="text" id="rowFormula" placeholder="value * 1.1" aria-label="Formula" aria-describedby="rowFormulaHelp" autocomplete="off" spellcheck="false" /><button class="btn">Apply</button>';
  const input = form.querySelector('input')!;
  const formulas = new Set(items.map(formulaOf));
  if (formulas.size === 1) input.value = [...formulas][0];
  else input.placeholder = 'mixed: type one for all';
  const help = document.createElement('p');
  help.id = 'rowFormulaHelp';
  help.className = 'menu-help';
  help.setAttribute('role', 'status');
  const unit = items[0].type === 'count' ? 'each count is 1' : `each measurement in ${items[0].type === 'area' ? 'sq ft' : items[0].type === 'volume' ? 'cu ft' : 'feet'}`;
  help.textContent = `value = ${unit}. Clear it to go back to what was measured.`;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const read = cleanFormula(input.value);
    if ('error' in read) {
      help.textContent = read.error;
      help.classList.add('bad');
      input.focus();
      return;
    }
    change(key, (m) => setFormula(m, read.formula));
    close();
    showHint(read.formula ? `${items[0].label}: quantity is now ${read.formula}` : `${items[0].label}: back to the measured quantity`);
  });
  return [heading('Formula'), form, help];
}

function open(key: string, x: number, y: number): void {
  closeMenus();
  const items = rowMarkups(key);
  if (!items.length) return;
  const current = new Set(items.map(layerOf));
  const title = document.createElement('div');
  title.className = 'menu-title';
  title.textContent = items[0].label;
  const picker = colorPicker((color) => {
    change(key, (m) => setColor(m, color));
    picker.set(color, items[0].type);
  });
  picker.set(items[0].color ?? '', items[0].type);
  const list = document.createElement('div');
  list.className = 'item-list';
  for (const name of knownLayers()) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'item-row layer-choice';
    const tick = document.createElement('span');
    tick.className = 'k';
    tick.textContent = current.has(name) ? '✓' : '';
    const label = document.createElement('span');
    label.className = 't';
    label.textContent = name;
    row.append(tick, label);
    row.addEventListener('click', () => assign(key, name));
    list.append(row);
  }
  const form = document.createElement('form');
  form.className = 'lib-add';
  form.innerHTML = '<input type="text" placeholder="New layer name" aria-label="New layer name" autocomplete="off" /><button class="btn">Add</button>';
  const input = form.querySelector('input')!;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = layerName(input.value);
    if (name) assign(key, name);
    else input.focus();
  });
  menu.replaceChildren(title, heading('Color'), picker.el, ...formulaForm(key, items), heading('Layer'), list, form);
  menu.classList.remove('hidden');
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 8))}px`;
  menu.querySelector('button')?.focus();
}

export function initRowMenu(): void {
  menu = document.createElement('div');
  menu.id = 'rowMenu';
  menu.className = 'float-menu hidden';
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', 'Color, formula and layer');
  document.body.append(menu);
  document.getElementById('markupTotals')!.addEventListener('contextmenu', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.qrow');
    if (!row) return;
    e.preventDefault();
    open(row.dataset.key!, e.clientX, e.clientY);
  });
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
    e.stopPropagation(); // not a tool shortcut
  });
  window.addEventListener('pointerdown', (e) => !menu.contains(e.target as Node) && close(), true);
}

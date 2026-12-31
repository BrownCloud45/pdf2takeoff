// Right-click a row in the Quantities panel: move its measurements to a layer
// that exists, or to a new one typed in.

import { state, emit } from './state';
import { groupKey } from './table';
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

function open(key: string, x: number, y: number): void {
  closeMenus();
  const items = rowMarkups(key);
  if (!items.length) return;
  const current = new Set(items.map(layerOf));
  const head = document.createElement('div');
  head.className = 'item-head';
  head.textContent = `Move ${items[0].label} to layer`;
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
  menu.replaceChildren(head, list, form);
  menu.classList.remove('hidden');
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 8))}px`;
  list.querySelector('button')?.focus();
}

export function initLayerMenu(): void {
  menu = document.createElement('div');
  menu.id = 'layerMenu';
  menu.className = 'float-menu hidden';
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', 'Move to a layer');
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

// Layers: place markups on named layers and toggle visibility — measure one
// trade, hide it, measure the next. Layer names ride inside the PDF comment
// ([layer:Name]) so they survive round-trips; the list of
// layers is kept with the takeoff (state.layers), so an empty one stays.

import { state, emit } from './state';

export const DEFAULT_LAYER = 'Default';

export function layerOf(m: { layer?: string }): string {
  return m.layer ?? DEFAULT_LAYER;
}

/** A typed layer name as it can be stored: brackets would end its tag in a saved PDF. */
export const layerName = (typed: string): string => typed.replace(/[[\]]/g, '').trim();

/** Every layer of the takeoff, Default first. */
export function knownLayers(): string[] {
  // whatever measurements are on is a layer too: read from a PDF, or a live session
  const set = new Set<string>([DEFAULT_LAYER, ...state.layers]);
  for (const m of state.markups) set.add(layerOf(m));
  return [...set];
}

/** Another drawing is being opened: none of this one's layers are its own. */
export function resetLayers(): void {
  state.layers = [];
  activeLayer = DEFAULT_LAYER;
  hidden.clear();
}

let activeLayer: string = DEFAULT_LAYER;
const hidden = new Set<string>();

export function getActiveLayer(): string {
  return activeLayer;
}

export function isVisibleLayer(m: { layer?: string }): boolean {
  return !hidden.has(layerOf(m));
}

let box: HTMLElement | null = null;

export function initLayers(): void {
  box = document.getElementById('layersBox');
  if (!box) return;
  box.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const eye = target.closest('[data-layer-eye]');
    if (eye) {
      const name = eye.getAttribute('data-layer-eye')!;
      if (hidden.has(name)) hidden.delete(name);
      else hidden.add(name);
      renderLayers();
      emit();
      return;
    }
    const del = target.closest('[data-layer-del]');
    if (del) {
      const name = del.getAttribute('data-layer-del')!;
      state.layers = state.layers.filter((l) => l !== name);
      hidden.delete(name);
      if (activeLayer === name) activeLayer = DEFAULT_LAYER;
      renderLayers();
      emit();
      return;
    }
    const pick = target.closest('[data-layer-pick]');
    if (pick) {
      activeLayer = pick.getAttribute('data-layer-pick')!;
      renderLayers();
      emit();
    }
  });
  document.getElementById('layerNewBtn')?.addEventListener('click', () => {
    const input = document.getElementById('layerNewName') as HTMLInputElement;
    const name = layerName(input.value);
    if (!name || name === DEFAULT_LAYER) {
      input.classList.add('invalid');
      setTimeout(() => input.classList.remove('invalid'), 600);
      return;
    }
    activeLayer = name;
    if (!state.layers.includes(name)) state.layers.push(name);
    input.value = '';
    renderLayers();
    emit();
  });
  (document.getElementById('layerNewName') as HTMLInputElement)?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('layerNewBtn')?.click();
  });
  renderLayers();
}

export function renderLayers(): void {
  if (!box) return;
  const list = document.getElementById('layerList')!;
  list.replaceChildren();
  // once used, a layer stays when the last measurement leaves it
  state.layers = knownLayers().slice(1);
  for (const name of knownLayers()) {
    const count = state.markups.filter((m) => layerOf(m) === name).length;
    const row = document.createElement('button');
    row.className = 'layer-row' + (name === activeLayer ? ' active' : '');
    row.dataset.layerPick = name;
    const eye = document.createElement('span');
    eye.className = 'layer-eye' + (hidden.has(name) ? ' off' : '');
    eye.dataset.layerEye = name;
    eye.textContent = hidden.has(name) ? '◌' : '◉';
    eye.title = hidden.has(name) ? 'Show layer' : 'Hide layer';
    row.append(eye, ` ${name}`);
    const n = document.createElement('span');
    n.className = 'layer-count';
    n.textContent = String(count);
    row.append(n);
    if (!count && name !== DEFAULT_LAYER) {
      const del = document.createElement('span');
      del.className = 'layer-del';
      del.dataset.layerDel = name;
      del.textContent = '✕';
      del.title = 'Delete this empty layer';
      row.append(del);
    }
    row.title = `Place new markups on "${name}"`;
    list.appendChild(row);
  }
}

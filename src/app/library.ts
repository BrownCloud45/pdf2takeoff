// Tool library: saved (type + label) presets — the Tool Chest equivalent.
// Activate a preset and every markup you place (or scan hit) carries its
// label, so takeoffs come out grouped without renaming rows. Presets persist
// globally in IndexedDB, not per file.

import { state, emit, calibrationFor, type ToolPreset } from './state';
import { MAX_FAVORITES, WIDE_CROSSWALKS, withStripingItems } from '../engine/striping';
import { savePresets } from './persistence';
import { setTool, showHint } from './tools';

const STRIPING_KEY = 'p2t-striping-library';

/** Put the striping items in the library once; after that it is the user's to edit. */
export function seedStriping(saved: ToolPreset[]): ToolPreset[] {
  try {
    const seeded = localStorage.getItem(STRIPING_KEY);
    if (saved.length && seeded === '2') return saved;
    localStorage.setItem(STRIPING_KEY, '2');
    if (saved.length && seeded === '1') {
      // seeded before the square-foot crosswalks existed: add just those
      const presets = [...saved, ...WIDE_CROSSWALKS.map((p) => ({ ...p }))];
      void savePresets(presets);
      return presets;
    }
  } catch {
    // storage blocked: nothing was saved either, so seeding again is right
  }
  const presets = withStripingItems(saved);
  void savePresets(presets);
  return presets;
}

/** Star or unstar an item. False when the favorites are already full. */
export function toggleFavorite(p: ToolPreset): boolean {
  if (!p.fav && state.presets.filter((x) => x.fav).length >= MAX_FAVORITES) return false;
  p.fav = !p.fav;
  void savePresets(state.presets);
  renderLibrary();
  return true;
}

export function typeIcon(type: ToolPreset['type']): string {
  return type === 'length' ? '📏' : type === 'area' ? '⬡' : type === 'count' ? '🔢' : type === 'perimeter' ? '↻' : type === 'volume' ? '◨' : '∠';
}

let listEl: HTMLElement;

export function initLibrary(): void {
  listEl = document.getElementById('presetList')!;
  const input = document.getElementById('presetLabel') as HTMLInputElement;

  document.getElementById('presetSave')?.addEventListener('click', () => {
    const label = input.value.trim();
    if (!label) {
      input.classList.add('invalid');
      setTimeout(() => input.classList.remove('invalid'), 600);
      return;
    }
    if (state.tool === 'pan' || state.tool === 'calibrate' || state.tool === 'scan' || state.tool === 'fill' || state.tool === 'viewport') {
      showHint('Pick a measuring tool first (L, A, N, P, O or G), then save it with this label');
      input.classList.add('invalid');
      setTimeout(() => input.classList.remove('invalid'), 600);
      return;
    }
    if (state.presets.some((p) => p.label.toLowerCase() === label.toLowerCase() && p.type === state.tool)) {
      input.classList.add('invalid');
      setTimeout(() => input.classList.remove('invalid'), 600);
      return;
    }
    state.presets.push({ type: state.tool, label });
    void savePresets(state.presets);
    input.value = '';
    renderLibrary();
    emit();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('presetSave')?.click();
  });

  listEl.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const del = target.closest('[data-del-preset]');
    if (del) {
      const idx = Number(del.getAttribute('data-del-preset'));
      const [gone] = state.presets.splice(idx, 1);
      if (state.activePreset === gone) state.activePreset = null;
      void savePresets(state.presets);
      renderLibrary();
      emit();
      return;
    }
    const star = target.closest('[data-fav-preset]');
    if (star) {
      const p = state.presets[Number(star.getAttribute('data-fav-preset'))];
      if (p && !toggleFavorite(p)) showHint(`Favorites are full (${MAX_FAVORITES}). Unstar one first.`);
      return;
    }
    const chip = target.closest('[data-preset]');
    if (chip) activatePreset(Number(chip.getAttribute('data-preset')));
  });

  renderLibrary();
}

/** Activate a preset: switch to its tool and label everything placed next. */
export function activatePreset(index: number): void {
  const preset = state.presets[index];
  if (!preset) return;
  state.activePreset = preset;
  setTool(preset.type);
  state.activePreset = preset; // setTool keeps matching types, restore anyway
  const drawn = preset.type !== 'count' && preset.type !== 'note';
  const share = preset.factor ? ` · ${Math.round(preset.factor * 100)}% of the area counts` : '';
  const how = preset.type === 'area' ? `outline all of it, right-click to finish${share}` : drawn ? 'click along it, right-click to finish' : 'click each one';
  const noScale = drawn && preset.type !== 'angle' && !calibrationFor(state.pageNum) ? ' · set the scale (C) to see its quantity' : '';
  showHint(`${preset.label} · ${how}${noScale} · ${drawn ? 'then right-click' : 'right-click'} for another item`);
  renderLibrary();
  emit();
}

export function renderLibrary(): void {
  if (!listEl) return;
  listEl.replaceChildren();
  if (state.presets.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'preset-empty';
    empty.textContent = 'Save a tool + label once (e.g. Length “D.29”); click it later to measure pre-labelled.';
    listEl.appendChild(empty);
    return;
  }
  state.presets.forEach((p, i) => {
    const chip = document.createElement('button');
    chip.className = 'preset-chip' + (state.activePreset === p ? ' active' : '');
    chip.dataset.preset = String(i);
    chip.innerHTML = `<span class="tag tag-${p.type}">${typeIcon(p.type)} ${p.type}</span><span class="preset-label">${escapeHtml(p.label)}</span><span class="preset-fav${p.fav ? ' on' : ''}" data-fav-preset="${i}" title="${p.fav ? 'Remove from' : 'Add to'} the right-click favorites">${p.fav ? '★' : '☆'}</span><span class="preset-del" data-del-preset="${i}" title="Delete preset">✕</span>`;
    chip.title = `Measure ${p.type} pre-labelled “${p.label}”`;
    listEl.appendChild(chip);
  });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

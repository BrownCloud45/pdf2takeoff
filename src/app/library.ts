// Tool library: saved (type + label) presets — the Tool Chest equivalent.
// Activate a preset and every markup you place (or scan hit) carries its
// label, so takeoffs come out grouped without renaming rows. Presets persist
// globally in IndexedDB, not per file.

import { state, emit, calibrationFor, type ToolPreset } from './state';
import { MAX_FAVORITES, WIDE_CROSSWALKS, withStripingItems, libraryFile, parseLibrary } from '../engine/striping';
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
  const form = document.getElementById('itemForm') as HTMLFormElement;
  const field = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const name = field<HTMLInputElement>('itemName');
  const unit = field<HTMLSelectElement>('itemUnit');
  const share = field<HTMLInputElement>('itemShare');
  const fav = field<HTMLInputElement>('itemFav');
  const error = field('itemError');
  const syncShare = () => (field('itemShareRow').hidden = unit.value !== 'area');
  const showForm = (on: boolean) => {
    form.hidden = !on;
    error.textContent = '';
    if (on) name.focus();
  };
  unit.addEventListener('change', syncShare);
  field('itemAddBtn').addEventListener('click', () => showForm(form.hidden));
  field('itemCancel').addEventListener('click', () => showForm(false));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const label = name.value.trim();
    const type = unit.value as ToolPreset['type'];
    const percent = type === 'area' ? Number(share.value) : 100;
    const full = state.presets.filter((p) => p.fav).length >= MAX_FAVORITES;
    error.textContent = !label
      ? 'Type a name first.'
      : state.presets.some((p) => p.type === type && p.label.toLowerCase() === label.toLowerCase())
        ? `${label} is already in the library.`
        : !(percent > 0 && percent <= 100)
          ? 'The share must be between 1 and 100%.'
          : fav.checked && full
            ? `Favorites are full (${MAX_FAVORITES}). Unstar one first, or untick Favorite.`
            : '';
    if (error.textContent) return;
    state.presets.push({ type, label, ...(fav.checked ? { fav: true } : {}), ...(percent < 100 ? { factor: Math.round(percent) / 100 } : {}) });
    void savePresets(state.presets);
    form.reset();
    syncShare();
    renderLibrary();
    listEl.scrollTop = listEl.scrollHeight;
    emit();
    showHint(`${label} added to the library`);
    name.focus(); // ready for the next one
  });

  field('librarySave').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([libraryFile(state.presets)], { type: 'application/json' }));
    a.download = 'striping-library.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    showHint(`Library saved to striping-library.json (${state.presets.length} items)`);
  });
  const file = field<HTMLInputElement>('libraryFile');
  field('libraryLoad').addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f) return;
    const items = parseLibrary(await f.text());
    if (!items) return showHint(`${f.name} is not a saved striping library`);
    if (!confirm(`Replace the ${state.presets.length} items in this library with the ${items.length} in ${f.name}?`)) return;
    state.presets = items;
    state.activePreset = null;
    void savePresets(items);
    renderLibrary();
    emit();
    showHint(`Library loaded: ${items.length} items`);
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
    empty.textContent = 'The library is empty. Add an item, or load a saved library.';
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

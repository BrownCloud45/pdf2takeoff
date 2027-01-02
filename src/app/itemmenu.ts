// Right-click on the drawing (with nothing being measured): a search box over the striping library with the
// favorites listed under it. Choosing an item switches to its tool with its
// label, so the next click measures or counts it.

import { state } from './state';
import { bindButtons, eventToView, viewToPdf } from './viewer';
import { copiedCount, copySelected, deleteSelected, paste, selectBox, selectedMarkups } from './selection';
import { compareState } from './compare';
import { activatePreset, toggleFavorite, typeIcon } from './library';
import { endDraft, isDrawing } from './tools';
import { colorOf } from './render';
import { closeMenus } from './chrome';
import { MAX_FAVORITES, searchLibrary } from '../engine/striping';
import type { ToolPreset } from './state';

let menu: HTMLElement;
let input: HTMLInputElement;
let listEl: HTMLElement;
let headEl: HTMLElement;
let actionsEl: HTMLElement;
let shown: ToolPreset[] = [];
let active = 0;
let at = { x: 0, y: 0 };

const isOpen = () => !menu.classList.contains('hidden');

function render(): void {
  const searching = !!input.value.trim();
  const favorites = state.presets.filter((p) => p.fav).slice(0, MAX_FAVORITES);
  shown = searching ? searchLibrary(state.presets, input.value) : favorites;
  active = Math.min(active, Math.max(0, shown.length - 1));
  headEl.textContent = searching ? 'Library' : `Favorites (${favorites.length} of ${MAX_FAVORITES})`;
  listEl.replaceChildren(
    ...shown.map((p, i) => {
      const row = document.createElement('div');
      row.className = 'item-row' + (state.activePreset === p ? ' current' : '');
      row.id = `item-opt-${i}`;
      row.setAttribute('role', 'option');
      const kind = document.createElement('span');
      kind.className = 'k';
      kind.textContent = typeIcon(p.type);
      kind.title = p.type;
      const label = document.createElement('span');
      label.className = 't';
      label.textContent = p.label;
      const star = document.createElement('button');
      star.type = 'button';
      star.tabIndex = -1;
      star.className = 'star' + (p.fav ? ' on' : '');
      star.textContent = p.fav ? '★' : '☆';
      star.title = p.fav ? 'Remove from favorites' : 'Add to favorites';
      star.setAttribute('aria-label', `${star.title}: ${p.label}`);
      star.addEventListener('click', (e) => {
        e.stopPropagation();
        if (toggleFavorite(p)) render();
        else headEl.textContent = `Favorites are full (${MAX_FAVORITES}). Unstar one first.`;
      });
      const dot = document.createElement('span');
      dot.className = 'preset-dot';
      dot.style.background = colorOf(p);
      row.append(kind, dot, label);
      if (p.key) {
        const key = document.createElement('kbd');
        key.textContent = p.key;
        row.append(key);
      }
      row.append(star);
      row.addEventListener('mousemove', () => {
        active = i;
        mark(false);
      });
      row.addEventListener('click', () => choose(i));
      return row;
    }),
  );
  if (!shown.length) {
    const empty = document.createElement('div');
    empty.className = 'item-empty';
    empty.textContent = searching ? 'Not in the library. Add it in the Library tab.' : 'No favorites yet. Search, then click a star.';
    listEl.append(empty);
  }
  place();
  mark();
}

/** What can be done with the selection and with what was copied, above the search. */
function renderActions(): void {
  const picked = selectedMarkups().length;
  const action = (text: string, run: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.textContent = text;
    b.addEventListener('click', () => {
      close();
      run();
    });
    return b;
  };
  const spot = eventToView({ clientX: at.x, clientY: at.y });
  actionsEl.replaceChildren(
    ...(picked ? [action(`Copy ${picked}`, copySelected), action(`Delete ${picked}`, deleteSelected)] : []),
    ...(copiedCount() ? [action(`Paste ${copiedCount()} here`, () => paste(spot && viewToPdf(spot)))] : []),
  );
}

/** Keep the whole menu on screen, also when the results are taller than the favorites. */
function place(): void {
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(at.x, window.innerWidth - width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(at.y, window.innerHeight - height - 8))}px`;
}

function mark(scroll = true): void {
  [...listEl.querySelectorAll('.item-row')].forEach((el, i) => el.setAttribute('aria-selected', String(i === active)));
  if (shown.length) {
    input.setAttribute('aria-activedescendant', `item-opt-${active}`);
    if (scroll) document.getElementById(`item-opt-${active}`)?.scrollIntoView({ block: 'nearest' });
  } else input.removeAttribute('aria-activedescendant');
}

function choose(i: number): void {
  const p = shown[i];
  if (!p) return;
  close();
  activatePreset(state.presets.indexOf(p));
}

function open(x: number, y: number): void {
  closeMenus();
  input.value = '';
  active = 0;
  at = { x, y };
  menu.classList.remove('hidden');
  renderActions();
  render();
  input.focus();
}

function close(): void {
  menu.classList.add('hidden');
  input.blur(); // or the next tool shortcut is typed into the hidden box
}

export function initItemMenu(surface: HTMLElement): void {
  menu = document.createElement('div');
  menu.id = 'itemMenu';
  menu.className = 'hidden';
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', 'Choose a striping item');
  menu.innerHTML = `
    <div class="item-actions"></div>
    <input type="text" role="combobox" aria-expanded="true" aria-controls="itemList" aria-autocomplete="list" aria-label="Search striping items" placeholder="Search striping items" autocomplete="off" spellcheck="false" />
    <div class="item-head" aria-live="polite"></div>
    <div class="item-list" id="itemList" role="listbox" aria-label="Striping items"></div>`;
  document.body.append(menu);
  input = menu.querySelector('input')!;
  actionsEl = menu.querySelector('.item-actions')!;
  headEl = menu.querySelector('.item-head')!;
  listEl = menu.querySelector('.item-list')!;

  bindButtons({
    click(x, y) {
      if (compareState.active || endDraft()) return;
      open(x, y);
    },
    box: selectBox,
    boxes: () => !compareState.active && !isDrawing() && !document.body.classList.contains('demo'),
  });

  input.addEventListener('input', () => {
    active = 0;
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length) active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      mark();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
    e.stopPropagation(); // typing here is not a tool shortcut
  });
  // clicking a row or star leaves the caret in the search box
  listEl.addEventListener('mousedown', (e) => e.preventDefault());
  menu.addEventListener('focusout', (e) => {
    if (!menu.contains(e.relatedTarget as Node | null)) close();
  });
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (!isOpen() || menu.contains(e.target as Node)) return;
      close();
      // the click that dismisses the menu must not also place a mark
      if (e.button === 0 && surface.contains(e.target as Node)) e.stopPropagation();
    },
    true,
  );
}

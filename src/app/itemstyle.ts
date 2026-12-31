// An item's colour and formula: what a new measurement starts with, setting
// them on measurements already made, and the swatches that pick a colour.

import { state, type Markup, type ToolPreset } from './state';
import { COLORS } from './render';
import { syncUpsertMarkup } from './session';
import { formulaOf } from '../engine/export';
import { findItem } from '../engine/striping';

type Style = Pick<Markup, 'color' | 'formula' | 'factor'>;

const same = (a: { type: string; label: string }, type: string, label: string) => a.type === type && a.label === label;

/**
 * What a new measurement of this item starts with: the same as the last one of
 * it in this takeoff, so a quantity row never mixes; else the library's.
 */
export function styleFor(type: ToolPreset['type'], label: string): Style {
  let from: Style | undefined;
  for (let i = state.markups.length - 1; i >= 0 && !from; i--) if (same(state.markups[i], type, label)) from = state.markups[i];
  from ??= state.presets.find((p) => same(p, type, label));
  return {
    ...(from?.color ? { color: from.color } : {}),
    ...(from?.formula ? { formula: from.formula } : {}),
    ...(from?.factor !== undefined && type === 'area' ? { factor: from.factor } : {}),
  };
}

/** Set a colour; '' goes back to the type's own. */
export function setColor(on: Style, color: string): void {
  if (color) on.color = color;
  else delete on.color;
}

/** Set a formula, in place of any area share; '' measures plainly. */
export function setFormula(on: Style, formula: string): void {
  delete on.factor;
  if (formula) on.formula = formula;
  else delete on.formula;
}

/** Give this item's measurements a library item's colour and formula. Returns how many there were. */
export function restyle(p: ToolPreset): number {
  const items = state.markups.filter((m) => same(m, p.type, p.label));
  for (const m of items) {
    setColor(m, p.color ?? '');
    setFormula(m, p.formula ?? '');
    if (p.factor !== undefined) m.factor = p.factor;
    syncUpsertMarkup(m);
  }
  return items.length;
}

/**
 * Rename one measurement. Named after a library item it becomes that item, with
 * its colour and formula, or the ones set for that item on this drawing. Any
 * other name leaves both as they were. Returns what to tell the person.
 */
export function renameMarkup(m: Markup, name: string): string {
  const item = findItem(state.presets, m.type, name);
  const label = item?.label ?? name;
  if (label === m.label) return '';
  const others = state.markups.filter((x) => x !== m && same(x, m.type, label));
  m.label = label;
  let mixed = '';
  if (item) {
    const from: Style = others.find((x) => x.color || formulaOf(x)) ?? item;
    setColor(m, from.color ?? '');
    setFormula(m, from.formula ?? '');
    if (from.factor !== undefined && m.type === 'area') m.factor = from.factor;
    const differ = others.filter((x) => formulaOf(x) !== formulaOf(m)).length;
    if (differ) mixed = ` · ${differ} other ${label} here ${differ === 1 ? 'has' : 'have'} a different formula: right-click it in Quantities to set one for all`;
  }
  syncUpsertMarkup(m);
  return `Renamed to ${label}${formulaOf(m) ? ` · quantity: ${formulaOf(m)}` : ''}${mixed}`;
}

const SWATCHES: [string, string][] = [
  ['Red', '#e11d48'], ['Orange', '#ea580c'], ['Yellow', '#eab308'], ['Green', '#16a34a'],
  ['Blue', '#2563eb'], ['Purple', '#7c3aed'], ['Black', '#111827'], ['Gray', '#94a3b8'],
];

/** Swatches, any other colour, and back to the default. */
export function colorPicker(onPick: (color: string) => void): { el: HTMLElement; set(color: string, type: string): void } {
  const el = document.createElement('div');
  el.className = 'swatches';
  const swatch = (name: string, color: string) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.title = name;
    b.setAttribute('aria-label', name);
    b.dataset.color = color;
    b.style.background = color;
    b.addEventListener('click', () => onPick(color));
    return b;
  };
  const other = document.createElement('input');
  other.type = 'color';
  other.title = 'Any other color';
  other.setAttribute('aria-label', 'Any other color');
  other.addEventListener('change', () => onPick(other.value));
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'swatch-reset';
  reset.textContent = 'Default';
  reset.addEventListener('click', () => onPick(''));
  el.append(...SWATCHES.map(([n, c]) => swatch(n, c)), other, reset);
  return {
    el,
    set(color, type) {
      for (const b of el.querySelectorAll<HTMLElement>('.swatch')) b.classList.toggle('on', b.dataset.color === color);
      other.classList.toggle('on', !!color && !SWATCHES.some(([, c]) => c === color));
      other.value = color || COLORS[type] || '#333333';
      reset.classList.toggle('on', !color);
    },
  };
}

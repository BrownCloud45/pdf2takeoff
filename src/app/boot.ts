// The page's entry point: the start page (recent take-offs and New Take-Off),
// drag and drop, and paste. The app itself (pdf.js, OCR, the tools, about
// 400 kB) is a separate chunk, loaded the moment someone opens a take-off or a
// file, and prefetched once the page has settled so opening still feels instant.

import './styles.css';
import { initTakeoffs } from './takeoffs';

type App = typeof import('./main');
let app: Promise<App> | null = null;
const loadApp = (): Promise<App> => (app ??= import('./main'));

const $ = (id: string) => document.getElementById(id);

/** While the app is still on its way, say so on the button that was pressed (a slow phone can take a moment). */
async function busy(target: HTMLElement | (() => HTMLElement | null) | null, run: (a: App) => Promise<void> | void): Promise<void> {
  let restore = () => {};
  const ready = await Promise.race([loadApp().then(() => true), new Promise((r) => setTimeout(() => r(false), 120))]);
  const el = ready ? null : typeof target === 'function' ? target() : target;
  if (el) {
    const label = el.textContent;
    const wasHidden = el.hidden;
    el.textContent = 'Opening…';
    el.hidden = false;
    el.setAttribute('aria-busy', 'true');
    // put back only what we changed: the app may have written its own message meanwhile
    restore = () => {
      el.removeAttribute('aria-busy');
      if (el.textContent !== 'Opening…') return;
      el.textContent = label;
      el.hidden = wasHidden;
    };
  }
  try {
    await run(await loadApp());
  } finally {
    restore();
  }
}
const fileInput = $('fileInput') as HTMLInputElement;
const dropzone = $('dropzone');

// opening files: the picker opens straight away (it needs the click's user
// gesture); the app loads while the person chooses
fileInput.addEventListener('change', () => {
  const files = [...(fileInput.files ?? [])];
  fileInput.value = '';
  if (files.length) void busy(landingNote, (a) => a.openFiles(files));
});

/** The start page's message line says a drawing is opening. */
const landingNote = (): HTMLElement | null => (document.body.classList.contains('landing') ? $('openNote') : null);
const pick = (): void => {
  void loadApp();
  fileInput.click();
};
for (const id of ['openBtn', 'newTakeoff']) $(id)?.addEventListener('click', pick);
$('demoBtn')?.addEventListener('click', (e) => void busy(e.currentTarget as HTMLElement, (a) => a.startDemo()));
initTakeoffs({
  open: (bytes, name) => void busy(landingNote, (a) => a.openBytes(bytes, name)),
  pick,
  say: (text) => {
    const note = $('openNote')!;
    note.textContent = text;
    note.hidden = false;
  },
});

// drag and drop anywhere on the page (start page and app alike), and paste a
// screenshot or a copied image (not while typing in a field)
for (const evt of ['dragover', 'dragenter'] as const) {
  addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone?.classList.add('drag');
    void loadApp(); // get ready while the file is still in the air
  });
}
for (const evt of ['dragleave', 'drop'] as const) {
  addEventListener(evt, (e) => {
    e.preventDefault();
    dropzone?.classList.remove('drag');
  });
}
addEventListener('drop', (e) => {
  const files = [...(e.dataTransfer?.files ?? [])];
  if (files.length) void busy(landingNote, (a) => a.openFiles(files));
});
addEventListener('paste', (e) => {
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  const files = [...(e.clipboardData?.files ?? [])];
  if (!files.length) return;
  e.preventDefault();
  void busy(landingNote, (a) => a.openFiles(files));
});

// a deep link that opens a drawing (?file=/examples/…) needs the app now
if (new URLSearchParams(location.search).has('file')) void loadApp();

// once the page has settled: the app in the background, or as soon as the
// pointer heads for a take-off or the button
const idle = (fn: () => void, timeout: number) => ('requestIdleCallback' in window ? requestIdleCallback(fn, { timeout }) : setTimeout(fn, timeout / 2));
addEventListener('load', () => setTimeout(() => idle(() => void loadApp(), 4000), 2500));
$('dropzone')?.addEventListener('pointerover', () => void loadApp(), { once: true });

// the start page is live (tests wait on this before clicking)
document.documentElement.dataset.boot = 'ready';

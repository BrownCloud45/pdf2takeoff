// Session persistence in IndexedDB, keyed by a fast sampled hash of the file
// bytes. Markups and calibrations survive refreshes and re-opens. The drawings
// are kept beside them (drawings.ts); nothing is uploaded anywhere.

import { state, type Markup, type Calibration, type ToolPreset } from './state';
import type { CustomColumn } from '../engine/export';
import type { Viewport } from '../engine/viewports';
import { fileHash } from '../engine/export';
import { keepDrawing } from './drawings';

const DB_NAME = 'pdf2takeoff-sessions';
const STORE = 'sessions';
const PRESET_STORE = 'presets';
let dbPromise: Promise<IDBDatabase | null> | null = null;
let opened: IDBDatabase | null = null; // once open, so a save on the way out need not wait

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        // guard BOTH stores: re-creating an existing one throws inside the
        // upgrade transaction and silently kills all persistence
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
        if (!req.result.objectStoreNames.contains(PRESET_STORE)) {
          req.result.createObjectStore(PRESET_STORE);
        }
      };
      req.onsuccess = () => resolve((opened = req.result));
      req.onerror = () => resolve(null);
    } catch {
      resolve(null); // private mode / blocked storage
    }
  });
  return dbPromise;
}

interface StoredSession {
  markups: Markup[];
  calibrations: [number, Calibration][];
  viewports?: Viewport[];
  layers?: string[];
  savedAt: number;
  /** Which saved copy of the PDF this belongs to. */
  copy?: string;
  /** Saved after the file had finished opening, so an empty list means everything was deleted. */
  complete?: true;
  /** What the take-off list shows; missing until the file is opened by the person (not the demo). */
  name?: string;
  pages?: number;
}

export interface RecentTakeoff {
  key: string;
  name: string;
  pages: number;
  count: number;
  savedAt: number;
}

let listed: Uint8Array | null = null;

/** Put the open drawing on the take-off list and keep a copy, so it reopens from there. */
export function listTakeoff(bytes: Uint8Array): void {
  listed = bytes;
  void keepDrawing(fileHash(bytes), bytes);
}

/** Every take-off on the list, newest first. */
export async function listSessions(): Promise<RecentTakeoff[]> {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    const out: RecentTakeoff[] = [];
    try {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve(out.sort((a, b) => b.savedAt - a.savedAt));
        const s = cursor.value as StoredSession;
        if (s.name) out.push({ key: String(cursor.key), name: s.name, pages: s.pages ?? 1, count: s.markups.length, savedAt: s.savedAt });
        cursor.continue();
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function deleteSession(key: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
  });
}

let saveTimer: number | undefined;
let held = false;

/**
 * Before opening another file: write what is still waiting, then save nothing
 * until releaseSaves(). A half-opened file has no measurements yet, and
 * saving that would wipe the ones about to be restored.
 */
export async function holdSaves(): Promise<void> {
  await flushSave();
  held = true;
}

export function releaseSaves(): void {
  held = false;
}

/** Write now what the autosave is waiting to. */
export async function flushSave(): Promise<void> {
  if (saveTimer === undefined) return;
  window.clearTimeout(saveTimer);
  await save();
}

// closing or leaving the tab must not lose the last change
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void flushSave();
});
for (const leaving of ['beforeunload', 'pagehide']) window.addEventListener(leaving, () => void flushSave());

/** Debounced autosave — call on any state change while a document is open. */
export function scheduleSave(): void {
  if (held || !state.fileBytes) return;
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void save(), 300);
}

async function save(): Promise<void> {
  saveTimer = undefined;
  const db = opened ?? (await openDb());
  if (!db || !state.fileBytes) return;
  const session: StoredSession = {
    markups: state.markups,
    calibrations: [...state.calibrations],
    viewports: state.viewports,
    layers: state.layers,
    savedAt: Date.now(),
    complete: true,
    ...(state.fileCopy ? { copy: state.fileCopy } : {}),
    ...(listed === state.fileBytes ? { name: state.fileName, pages: state.pageCount } : {}),
  };
  try {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(session, fileHash(state.fileBytes));
    tx.commit(); // or a closing tab drops it
  } catch {
    /* storage full or unavailable */
  }
}

/**
 * Restore the autosave for these exact bytes. True when there was one, even if
 * everything in it had been deleted.
 */
export async function restoreSession(bytes: Uint8Array): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(fileHash(bytes));
      req.onsuccess = () => {
        const s = req.result as StoredSession | undefined;
        if (!s || !Array.isArray(s.markups) || (!s.markups.length && !s.complete) || s.copy !== state.fileCopy) {
          resolve(false);
          return;
        }
        state.markups = s.markups;
        // an autosave from before copies carried their scale may have none
        if (s.calibrations?.length) state.calibrations = new Map(s.calibrations);
        if (Array.isArray(s.viewports)) state.viewports = s.viewports;
        if (Array.isArray(s.layers)) state.layers = s.layers;
        resolve(true);
      };
      req.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

// --- tool library (global, not per-file) ---

const PRESET_KEY = 'default';

export async function savePresets(presets: ToolPreset[]): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(PRESET_STORE, 'readwrite');
    tx.objectStore(PRESET_STORE).put(presets, PRESET_KEY);
  } catch {
    /* storage unavailable */
  }
}

export async function loadPresets(): Promise<ToolPreset[]> {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const req = db.transaction(PRESET_STORE, 'readonly').objectStore(PRESET_STORE).get(PRESET_KEY);
      req.onsuccess = () => {
        const list = req.result as ToolPreset[] | undefined;
        resolve(Array.isArray(list) ? list.filter((p) => p && typeof p.label === 'string') : []);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

const COLUMN_KEY = 'columns';

export async function saveColumns(columns: CustomColumn[]): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(PRESET_STORE, 'readwrite');
    tx.objectStore(PRESET_STORE).put(columns, COLUMN_KEY);
  } catch {
    /* storage unavailable */
  }
}

export async function loadColumns(): Promise<CustomColumn[]> {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const req = db.transaction(PRESET_STORE, 'readonly').objectStore(PRESET_STORE).get(COLUMN_KEY);
      req.onsuccess = () => {
        const list = req.result as CustomColumn[] | undefined;
        resolve(Array.isArray(list) ? list.filter((c) => c && typeof c.formula === 'string') : []);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

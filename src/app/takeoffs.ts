// The start page: recent take-offs, newest first, and a New Take-Off button.

import { listSessions, deleteSession, type RecentTakeoff } from './persistence';
import { drawingKeys, loadDrawing, deleteDrawing } from './drawings';

const plural = (n: number, word: string): string => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

function when(ms: number): string {
  const d = new Date(ms);
  const midnight = new Date().setHours(0, 0, 0, 0);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (ms >= midnight) return `Today, ${time}`;
  if (ms >= new Date(midnight).setDate(new Date(midnight).getDate() - 1)) return `Yesterday, ${time}`;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

interface Actions {
  /** Open a drawing kept in this browser. */
  open(bytes: Uint8Array, name: string): void;
  /** Show the file picker. */
  pick(): void;
  /** Say something under the heading. */
  say(text: string): void;
}

let actions: Actions;

export function initTakeoffs(a: Actions): void {
  actions = a;
  void renderTakeoffs();
  // coming back with the browser's Back button, or from another tab
  addEventListener('pageshow', (e) => e.persisted && void renderTakeoffs());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && document.body.classList.contains('landing')) void renderTakeoffs();
  });
}

export async function renderTakeoffs(): Promise<void> {
  const [takeoffs, kept] = await Promise.all([listSessions(), drawingKeys()]);
  document.getElementById('takeoffList')!.replaceChildren(...takeoffs.map((t) => row(t, kept.has(t.key))));
  document.getElementById('takeoffEmpty')!.hidden = takeoffs.length > 0;
}

function row(t: RecentTakeoff, kept: boolean): HTMLLIElement {
  const li = document.createElement('li');
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'takeoff-open';
  const name = document.createElement('b');
  name.textContent = t.name;
  name.title = t.name;
  const about = document.createElement('span');
  about.textContent = `${plural(t.pages, 'sheet')} · ${plural(t.count, 'measurement')}`;
  const date = document.createElement('time');
  date.dateTime = new Date(t.savedAt).toISOString();
  date.textContent = when(t.savedAt);
  open.append(name, about, date);

  const choose = (): void => {
    actions.say(`This browser has the measurements for ${t.name} but not the drawing. Choose the file to carry on.`);
    actions.pick();
  };
  open.addEventListener('click', async () => {
    if (!kept) return choose();
    const bytes = await loadDrawing(t.key);
    if (bytes) actions.open(bytes, t.name);
    else choose();
  });

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'takeoff-delete';
  del.textContent = '✕';
  del.title = 'Delete this take-off';
  del.setAttribute('aria-label', `Delete ${t.name}`);
  del.addEventListener('click', async () => {
    if (!confirm(`Delete the take-off "${t.name}" and its ${plural(t.count, 'measurement')} from this browser? This can't be undone. Your own PDF file is not touched.`)) return;
    await Promise.all([deleteSession(t.key), deleteDrawing(t.key)]);
    await renderTakeoffs();
  });
  li.append(open, del);
  return li;
}

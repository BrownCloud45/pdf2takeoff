// The Labels checkbox in the tool rail: whether names and quantities are
// written on the sheet beside each measurement. Off unless ticked.

const KEY = 'p2t-labels';

export function initLabels(svg: SVGSVGElement, say: (text: string) => void): void {
  const box = document.getElementById('labelsToggle') as HTMLInputElement;
  const show = () => svg.classList.toggle('no-labels', !box.checked);
  try {
    box.checked = localStorage.getItem(KEY) === 'on';
  } catch {
    box.checked = false; // storage blocked: just not remembered
  }
  show();
  box.addEventListener('change', () => {
    box.blur(); // or the tool shortcuts stay silent, as if typing in a field
    show();
    try {
      localStorage.setItem(KEY, box.checked ? 'on' : 'off');
    } catch {
      // storage blocked
    }
    say(box.checked ? 'Labels are on · names and quantities show on the sheet' : 'Labels are off · point at a measurement to see its name and quantity');
  });
}

import { create } from 'zustand';

/* Light or dark interface. The system decides until someone chooses the other one. canvas.css has both sets of colours, and
   views/canvas.html applies the choice before the first paint. The map is never themed: it is a drawing on white paper. */
const KEY = 'simplemappr.canvas.theme', system = matchMedia('(prefers-color-scheme: dark)');
const chosen = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
export const useDark = create<{ dark: boolean }>(() => ({ dark: (document.documentElement.dataset.theme ?? (system.matches ? 'dark' : 'light')) === 'dark' }));
function show(theme: string | null) {
  if (theme) document.documentElement.dataset.theme = theme; else delete document.documentElement.dataset.theme;
  useDark.setState({ dark: theme ? theme === 'dark' : system.matches });
}
export function setDark(dark: boolean) {
  // Choosing what the system has anyway means following it again.
  const theme = dark === system.matches ? null : dark ? 'dark' : 'light';
  try { theme ? localStorage.setItem(KEY, theme) : localStorage.removeItem(KEY); } catch { /* storage is off: it holds until the page closes */ }
  show(theme);
}
system.addEventListener('change', () => show(chosen()));
addEventListener('storage', e => { if (e.key === KEY) show(e.newValue); });

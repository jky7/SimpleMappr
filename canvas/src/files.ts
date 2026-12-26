import { toast } from 'sonner';
import { act, useStore } from './store';
import { config } from './config';
import { blankDoc, fileName, toMap } from './document';
import { fingerprint, handOff, keep, readMap } from './persist';
import { listMaps, openMap, saveMap, shareMap } from './api';
import { t } from './i18n';

export const link = (path: string) => `${config.base}${path}${config.locale === 'en_US' ? '' : `${path.includes('?') ? '&' : '?'}locale=${config.locale}`}`;
export const signIn = () => { handOff(); location.href = link('/login?editor=beta'); };
export function signOut() { keep(); const f = document.createElement('form'); f.method = 'post'; f.action = `${config.base}/logout`; for (const [name, value] of [['_csrf', config.csrfToken], ['editor', 'beta']]) { const i = document.createElement('input'); i.type = 'hidden'; i.name = name; i.value = value; f.append(i); } document.body.append(f); f.submit(); }

export function newMap() {
  const s = act(); if (!s.doc.points.length && !s.doc.regions.length && !s.doc.wkt.length && fingerprint(s.doc) === fingerprint(blankDoc())) return;
  s.load(blankDoc()); toast(t('New map'), { action: { label: t('Undo'), onClick: () => act().undo() } });
}
export async function open(mid: number) {
  const r = await openMap(mid), doc = readMap(r); if (!doc.title) doc.title = r.title;
  act().load(doc, { mid, title: doc.title.trim(), share: r.share_url }); useStore.setState({ savedText: fingerprint(doc) });
  toast(t('Opened “{title}”', { title: r.title }), { action: { label: t('Undo'), onClick: () => act().undo() } });
}
const same = (a: string, b: string) => a.trim().localeCompare(b.trim(), undefined, { sensitivity: 'base' }) === 0;
/** Saves, or opens the one question that stands in the way. Titles are unique, so a reused one would replace a map. */
export async function save(replace = false): Promise<boolean> {
  const s = act(), title = s.doc.title.trim();
  if (!config.user) { s.set({ dialog: 'signin' }); return false; }
  if (!title) { s.set({ dialog: 'title' }); return false; }
  try {
    if (!replace && !(s.saved && same(s.saved.title, title)) && (await listMaps()).some(m => same(m.title, title))) { act().set({ dialog: 'replace' }); return false; }
    const doc = act().doc, r = await saveMap(toMap(doc));
    useStore.setState({ saved: { mid: r.mid, title, share: r.share_url }, savedText: fingerprint(doc) }); toast.success(t('Map saved'));
    return true;
  } catch (e) { toast.error(t('The map was not saved'), { description: (e as Error).message }); return false; }
}
export async function share(): Promise<void> {
  const s = act(); if (!config.user) { s.set({ dialog: 'signin' }); return; }
  if ((!s.saved || s.savedText !== fingerprint(s.doc)) && !await save()) return;
  try {
    const saved = act().saved!; if (!saved.share) { const r = await shareMap(saved.mid); useStore.setState({ saved: { ...saved, share: r.url } }); }
    act().set({ dialog: 'share' });
  } catch (e) { toast.error(t('No link was made'), { description: (e as Error).message }); }
}
export function saveSettings() {
  const d = act().doc, a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(toMap(d), null, 1)], { type: 'application/json' }));
  a.download = `${fileName(d.title)}.simplemappr.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
export async function copy(text: string) { try { await navigator.clipboard.writeText(text); toast.success(t('Copied')); } catch { toast.error(t('Copying is blocked. Select the text and copy it yourself.')); } }

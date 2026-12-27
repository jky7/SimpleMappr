import '../../public/javascript/map-document.js';
import '../../public/javascript/editor-storage.js';
import { config } from './config';
import { act, isFull, useStore } from './store';
import { fromMap, toMap } from './document';
import type { Doc } from './types';

/* The browser copy is the classic editor's own, under the same key and in the same format, so the two editors
   always open on the same map. */
declare global {
  interface Window {
    SimpleMapprStorage: { init: (scope: string, legacy: boolean) => void; current: (value?: unknown) => unknown; timeline(): { past: unknown[]; future: unknown[] }; saveTimeline(past: unknown[], current: unknown, future: unknown[]): void };
    SimpleMapprDocument: { normalize: (source: unknown, groups?: number) => unknown };
  }
}
export const readMap = (source: unknown): Doc => fromMap(window.SimpleMapprDocument.normalize(source, config.maxLayers));
const LINK = `simplemappr.canvas.v1.${config.storageScope}`, HANDOFF = 'simplemappr.canvas.handoff', SCREEN = 'simplemappr.canvas.screen';
/** What counts as a change worth saving: the map, but not the download choices. */
const prints = new WeakMap<Doc, string>();
export const fingerprint = (d: Doc) => { let text = prints.get(d); if (text === undefined) { const { download_factor: _f, download_filetype: _t, bbox_rubberband: _c, ...m } = toMap(d); prints.set(d, text = JSON.stringify(m)); } return text; };

let timer = 0, changed = false, touched = false;
/** Writes the browser copy, unless nothing changed here: another tab may have written a newer one since. */
export function keep() {
  clearTimeout(timer); if (!changed) return; changed = false;
  const s = act();
  try { window.SimpleMapprStorage.saveTimeline(s.past.slice(-19).map(toMap), toMap(s.doc), s.future.slice(0, 19).map(toMap)); } catch { /* too large, or storage is off: the map stays in memory */ }
  try { localStorage.setItem(SCREEN, isFull(s) ? s.screen : ''); } catch { /* storage is off */ }
  try { s.saved ? localStorage.setItem(LINK, JSON.stringify({ ...s.saved, text: s.savedText.length < 2e5 ? s.savedText : '' })) : localStorage.removeItem(LINK); } catch { /* storage is off */ }
}
/** A guest who signs in to save keeps the map they were working on. Coming back without signing in drops it, as it may be out of date by the next time. */
export function handOff() { keep(); try { sessionStorage.setItem(HANDOFF, JSON.stringify(toMap(act().doc))); } catch { /* storage is off */ } }
const dropHandOff = () => { try { sessionStorage.removeItem(HANDOFF); } catch { /* storage is off */ } };

function restore(): boolean {
  let handed: string | null = null;
  try { handed = sessionStorage.getItem(HANDOFF); sessionStorage.removeItem(HANDOFF); } catch { /* storage is off */ }
  if (handed && config.user) { try { useStore.setState({ doc: readMap(JSON.parse(handed)), saved: null }); changed = true; return true; } catch { /* fall back to the stored map */ } }
  const current = window.SimpleMapprStorage.current(); if (!current) return false;
  const doc = readMap(current), { past, future } = window.SimpleMapprStorage.timeline();
  useStore.setState({ doc, past: past.map(readMap), future: future.map(readMap) });
  try { useStore.setState({ screen: localStorage.getItem(SCREEN) ?? '' }); } catch { /* storage is off */ }
  try {
    const link = JSON.parse(localStorage.getItem(LINK) || 'null');
    if (config.user && link && Number.isInteger(link.mid) && link.title === doc.title.trim()) useStore.setState({ saved: { mid: link.mid, title: link.title, share: link.share ?? null }, savedText: link.text || '' });
  } catch { /* no link */ }
  return true;
}
export function startStorage() {
  window.SimpleMapprStorage.init(config.storageScope, config.migrateLegacyStorage);
  try { restore(); } catch { /* an unreadable copy must not stop the editor */ }
  useStore.subscribe((s, before) => { if ((s.doc !== before.doc && (touched || s.doc !== s.echo)) || s.saved !== before.saved) { changed = touched = true; clearTimeout(timer); timer = window.setTimeout(keep, 400); } });
  addEventListener('pagehide', keep);
  // Coming back with the browser's Back button after working in the classic editor.
  addEventListener('pageshow', e => {
    if (!e.persisted) return;
    dropHandOff();
    window.SimpleMapprStorage.init(config.storageScope, false);
    const current = window.SimpleMapprStorage.current();
    if (!current) return;
    const doc = readMap(current), { past, future } = window.SimpleMapprStorage.timeline();
    touched = changed = false;
    useStore.setState({ doc, echo: doc, past: past.map(readMap), future: future.map(readMap),
      ...(fingerprint(doc) !== fingerprint(act().doc) ? { saved: null } : {}) });
  });
}

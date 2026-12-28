import '../../public/javascript/map-document.js';
import '../../public/javascript/editor-storage.js';
import { config } from './config';
import { act, newLine, useStore, windowSize } from './store';
import { fromMap, toMap } from './document';
import type { Doc } from './types';

/* The browser copy is the classic editor's own, under the same key and in the same format, so the two editors
   always open on the same map. Beta's full-screen mode is kept in SCREEN separately so raw window dimensions
   never hijack Classic's tabbed layout. */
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

/** Strip transient full-screen window dimensions back to the snapshot's figure size before writing to shared storage. */
const sharedDoc = (d: Doc): Doc =>
  d.full ? { ...d, width: d.full.width, height: d.full.height, crop: '', full: undefined } : d;

function readScreen(): { w: number; h: number } | string | null {
  try {
    const raw = localStorage.getItem(SCREEN);
    if (!raw) return null;
    if (raw.startsWith('{')) {
      const v = JSON.parse(raw);
      if (v && Number.isFinite(v.w) && Number.isFinite(v.h) && v.w >= 2 && v.h >= 2) return { w: Math.round(v.w), h: Math.round(v.h) };
      return null;
    }
    return /^\d+x\d+$/.test(raw) ? raw : null;
  } catch { return null; }
}

/** Reapply Beta's full-screen mode synchronously before the first render when the shared document still has its saved figure size. */
function applyStoredScreen(doc: Doc, past: Doc[], future: Doc[]) {
  const saved = readScreen();
  const room = typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0
    ? windowSize({ w: window.innerWidth, h: window.innerHeight }) : null;
  // History does not record where one document ends and the next begins, so each restored entry counts as its own.
  doc = newLine(doc); past = past.map(newLine); future = future.map(newLine);
  if (!saved || !room) return { doc, past, future };
  const matchesNew = typeof saved !== 'string' && doc.width === saved.w && doc.height === saved.h;
  const matchesLegacy = typeof saved === 'string' && `${doc.width}x${doc.height}` === saved;
  if (!matchesNew && !matchesLegacy) return { doc, past, future };
  const full = matchesNew ? { width: saved.w, height: saved.h } : { width: 900, height: 450 };
  const matchKey = `${doc.width}x${doc.height}`;
  const expand = (d: Doc): Doc => `${d.width}x${d.height}` === matchKey ? { ...d, width: room.width, height: room.height, crop: '', full } : d;
  return { doc: expand(doc), past: past.map(expand), future: future.map(expand) };
}

const screenValue = (d: Doc) => d.full ? JSON.stringify({ w: d.full.width, h: d.full.height }) : '';

/** Identifies the browser copy. The link to a saved map holds only for the copy Beta wrote with it, as the classic editor may have started another map since. */
function copyMark(): string {
  const text = JSON.stringify(window.SimpleMapprStorage.current()); let a = 0, b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 13); }
  return `${text.length}.${a >>> 0}.${b >>> 0}`;
}

let timer = 0, changed = false, touched = false;
/** Writes the browser copy, unless nothing changed here: another tab may have written a newer one since. */
export function keep() {
  clearTimeout(timer); if (!changed) return; changed = false;
  const s = act(); let stored = false;
  try {
    window.SimpleMapprStorage.saveTimeline(
      s.past.slice(-19).map(d => toMap(sharedDoc(d))),
      toMap(sharedDoc(s.doc)),
      s.future.slice(0, 19).map(d => toMap(sharedDoc(d))),
    );
    stored = true;
  } catch { /* too large, or storage is off: the map stays in memory */ }
  try { localStorage.setItem(SCREEN, screenValue(s.doc)); } catch { /* storage is off */ }
  try { s.saved && stored ? localStorage.setItem(LINK, JSON.stringify({ ...s.saved, copy: copyMark(), text: s.savedText.length < 2e5 ? s.savedText : '' })) : localStorage.removeItem(LINK); } catch { /* storage is off */ }
}
/** A guest who signs in to save keeps the map they were working on. Coming back without signing in drops it, as it may be out of date by the next time. */
export function handOff() {
  keep();
  const d = act().doc;
  try { localStorage.setItem(SCREEN, screenValue(d)); } catch { /* storage is off */ }
  try { sessionStorage.setItem(HANDOFF, JSON.stringify(toMap(sharedDoc(d)))); } catch { /* storage is off */ }
}
const dropHandOff = () => { try { sessionStorage.removeItem(HANDOFF); } catch { /* storage is off */ } };

function restore(): boolean {
  let handed: string | null = null;
  try { handed = sessionStorage.getItem(HANDOFF); sessionStorage.removeItem(HANDOFF); } catch { /* storage is off */ }
  if (handed && config.user) {
    try {
      const state = applyStoredScreen(readMap(JSON.parse(handed)), [], []);
      useStore.setState({ ...state, saved: null });
      changed = true; return true;
    } catch { /* fall back to the stored map */ }
  }
  const current = window.SimpleMapprStorage.current(); if (!current) return false;
  const doc = readMap(current), { past, future } = window.SimpleMapprStorage.timeline();
  const state = applyStoredScreen(doc, past.map(readMap), future.map(readMap));
  useStore.setState(state);
  try {
    const link = JSON.parse(localStorage.getItem(LINK) || 'null');
    if (config.user && link && Number.isInteger(link.mid) && link.copy === copyMark()) useStore.setState({ saved: { mid: link.mid, title: link.title, share: link.share ?? null }, savedText: link.text || '' });
  } catch { /* no link */ }
  return true;
}
export function startStorage() {
  window.SimpleMapprStorage.init(config.storageScope, config.migrateLegacyStorage);
  try { restore(); } catch { /* an unreadable copy must not stop the editor */ }
  useStore.subscribe((s, before) => {
    if ((s.doc !== before.doc && (touched || s.doc !== s.echo)) || s.saved !== before.saved) {
      changed = touched = true; clearTimeout(timer); timer = window.setTimeout(keep, 400);
    }
  });
  addEventListener('pagehide', keep);
  // Coming back with the browser's Back button after working in the classic editor.
  addEventListener('pageshow', e => {
    if (!e.persisted) return;
    dropHandOff();
    window.SimpleMapprStorage.init(config.storageScope, false);
    const current = window.SimpleMapprStorage.current();
    if (!current) return;
    const doc = readMap(current), { past, future } = window.SimpleMapprStorage.timeline();
    const state = applyStoredScreen(doc, past.map(readMap), future.map(readMap));
    touched = changed = false;
    useStore.setState({ ...state, echo: state.doc,
      ...(fingerprint(state.doc) !== fingerprint(act().doc) ? { saved: null } : {}) });
  });
}

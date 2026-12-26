import { create } from 'zustand';
import { blankDoc, newArea, newPoints, ORIGINS, WORLD } from './document';
import { nextColor } from './colors';
import { config } from './config';
import { boundsAt, frameOf, recentred, settled, zoomed, fitted, places, corners, type XY } from './geo';
import type { AreaLayer, Doc, Kind, PointLayer, Tool } from './types';

const viewOf = (d: Doc) => ({ bbox: d.bbox, bboxProjection: d.bboxProjection, bboxOrigin: d.bboxOrigin });
const sizeKey = (d: { width: number; height: number }) => `${d.width}x${d.height}`;
const startOf = (d: Doc) => d.start ?? { view: viewOf(d), size: sizeKey(d) };
/** A starting view at the document's size, seen from a central longitude. Unchanged, it is given back to the last digit, so the server draws the very same picture. */
const startedFrom = (d: Doc, { view, size }: NonNullable<Doc['start']>, origin: string) => view.bboxOrigin === origin && size === sizeKey(d) ? view.bbox : recentred({ ...frameOf(d), bbox: view.bbox, origin: view.bboxOrigin }, origin);
/** Pressing undo should not throw away where you are looking, unless the step changed what the view is measured in. */
const keepView = (to: Doc, now: Doc): Doc => settled(to) && settled(now) && to.projection === now.projection && to.origin === now.origin && to.width === now.width && to.height === now.height
  ? { ...to, ...viewOf(now), start: now.start } : to;

export type Hover = { id: string; line: number } | null;
export type State = {
  doc: Doc; /** The document as the server last confirmed it, which is not a change made here. */ echo: Doc | null; past: Doc[]; future: Doc[]; stamp: { key: string; at: number };
  tool: Tool; sel: { kind: Kind; id: string } | null; hover: Hover; focus: { id: string; line: number } | null;
  tab: 'data' | 'table' | 'style'; sheet: boolean; dialog: string;
  /** A drag, pinch or wheel turn is under way: the next render waits for it to end. */
  moving: boolean;
  /** The room the window has for the map, and the map size that last filled it, as "1920x1080". */
  room: { w: number; h: number }; screen: string;
  /** The saved map this document came from, and the document as it was saved. */
  saved: { mid: number; title: string; share: string | null } | null; savedText: string;
  edit: (fn: (d: Doc) => Partial<Doc>, key?: string) => void;
  view: (bbox: string) => void; settle: (sent: Doc, bbox: string, projection: string, origin: string, rotation: number) => void;
  load: (d: Doc, saved?: State['saved']) => void; undo: () => void; redo: () => void;
  patch: (kind: Kind, id: string, p: Partial<PointLayer & AreaLayer>, key?: string) => void;
  add: (kind: Kind, p?: Partial<PointLayer & AreaLayer>) => string | null; remove: (kind: Kind, id: string) => void;
  set: (p: Partial<State>) => void;
};
const fresh = { future: [] as Doc[], stamp: { key: '', at: 0 }, sel: null, hover: null, focus: null, tool: 'move' as Tool };

export const useStore = create<State>((set, get) => ({
  doc: blankDoc(), echo: null, past: [], ...fresh, tab: 'data', sheet: false, dialog: '', moving: false, room: { w: 0, h: 0 }, screen: '', saved: null, savedText: '',
  // Edits with the same key inside 800 ms are one undo step: a slider drag, a word typed.
  edit: (fn, key = '') => set(s => {
    const now = Date.now(), join = key !== '' && key === s.stamp.key && now - s.stamp.at < 800;
    return { doc: { ...s.doc, ...fn(s.doc) }, past: join ? s.past : [...s.past.slice(-60), s.doc], future: [], stamp: { key, at: now } };
  }),
  // Moving around is not an edit. It does end a crop, whose rectangle belongs to the old view.
  view: bbox => set(s => settled(s.doc) && bbox !== s.doc.bbox ? { doc: { ...s.doc, bbox, crop: '', start: undefined } } : s),
  settle: (sent, bbox, projection, origin, rotation) => set(s => {
    if (s.doc.bbox !== sent.bbox || s.doc.bboxProjection !== sent.bboxProjection || s.doc.bboxOrigin !== sent.bboxOrigin || s.doc.projection !== projection) return s;
    const echo = { ...s.doc, bbox, bboxProjection: projection, bboxOrigin: origin, rotation: s.doc.rotation === sent.rotation ? rotation : s.doc.rotation }; return { doc: echo, echo };
  }),
  // A map that is opened keeps its own size, so it fills the window only when it has the window's size.
  load: (doc, saved = null) => set(s => ({ ...fresh, past: [...s.past.slice(-60), s.doc], doc, saved, screen: sizeKey(doc) === sizeKey(windowSize(s.room)) ? sizeKey(doc) : '' })),
  undo: () => set(s => { const p = s.past.at(-1); return p ? { doc: keepView(p, s.doc), past: s.past.slice(0, -1), future: [s.doc, ...s.future], stamp: { key: '', at: 0 } } : s; }),
  redo: () => set(s => { const f = s.future[0]; return f ? { doc: keepView(f, s.doc), future: s.future.slice(1), past: [...s.past, s.doc], stamp: { key: '', at: 0 } } : s; }),
  patch: (kind, id, p, key) => get().edit(d => ({ [kind]: (d[kind] as (PointLayer | AreaLayer)[]).map(l => l.id === id ? { ...l, ...p } : l) }), key ?? `${id}:${Object.keys(p)}`),
  add: (kind, p = {}) => {
    if (get().doc[kind].length >= config.maxLayers) return null;
    const own = { color: nextColor(kind, get().doc[kind]), ...p }, layer = kind === 'points' ? newPoints(own) : newArea(own);
    get().edit(d => ({ [kind]: [...d[kind], layer] })); set({ sel: { kind, id: layer.id } });
    return layer.id;
  },
  remove: (kind, id) => { get().edit(d => ({ [kind]: (d[kind] as { id: string }[]).filter(l => l.id !== id) })); set(s => ({ sel: s.sel?.id === id ? null : s.sel })); },
  set: p => set(p),
}));
export const act = () => useStore.getState();
export const useDoc = <T,>(pick: (d: Doc) => T) => useStore(s => pick(s.doc));

/* ---- Changes that touch the view ---- */

/**
 * As in the classic editor: name the new projection and leave the old view in place for the server to convert. The
 * server zooms out to do that, so every angle is converted from the view the first change started from.
 */
export function setProjection(projection: string, origin = ORIGINS[projection] ?? '') {
  const d = act().doc; if (projection === d.projection && origin === d.origin) return;
  const from = projection === d.projection ? startOf(d) : undefined;
  act().edit(() => ({ projection, origin, crop: '', ...from?.view, start: from }), 'projection');
}
/** Back to the usual angle and the view before it was changed or, if the map was moved since, the same place and scale. */
export function resetOrigin() {
  const d = act().doc, origin = ORIGINS[d.projection], from = startOf(d); if (d.origin === origin) return;
  const bbox = from.view.bboxProjection === d.projection ? startedFrom(d, from, origin) : null;
  if (!bbox) { setProjection(d.projection, origin); return; }
  act().edit(() => ({ origin, crop: '', bbox, bboxProjection: d.projection, bboxOrigin: origin, start: from.view.bboxOrigin === origin ? from : undefined }));
}
export const zoomBy = (k: number, at?: XY) => { const d = act().doc; if (settled(d)) act().view(zoomed(frameOf(d), k, ...(at ?? []))); };
export function zoomToData(): boolean {
  const d = act().doc, all = [...places(d), ...corners(d)], b = settled(d) && all.length ? fitted(frameOf(d), all) : null;
  if (b) act().view(b); return !!b;
}
/** The projection's own full view, which is what the server uses when it is given no usable bounds. */
export function wholeView() {
  const d = act().doc, p = config.projections.find(x => x.key === d.projection), e = p?.extent;
  if (d.projection === 'epsg:4326') { act().view(boundsAt(frameOf(d), 0, 0, 360 / (d.width - 1))); return; }
  if (!settled(d) || !e) return;
  const edge: XY[] = []; for (let i = 0; i <= 12; i++) for (const y of [e[1], (e[1] + e[3]) / 2, e[3]]) edge.push([e[0] + (e[2] - e[0]) * i / 12, y]);
  const b = fitted(frameOf(d), edge, .01); if (b) act().view(b);
}
/** The size that fills the window, within what the server draws. */
export const windowSize = (room: State['room']) => ({ width: Math.min(5000, Math.ceil(room.w)), height: Math.min(4000, Math.ceil(room.h)) });
export const isFull = (s: State) => s.screen !== '' && s.screen === sizeKey(s.doc);
/** The whole view stays visible: the same box is fitted to the new shape, exactly as the server would. */
function resized(d: Doc, width: number, height: number): Doc {
  const from = startOf(d), to: Doc = { ...d, ...from.view, width, height, crop: '', start: from };
  return settled(to) ? { ...to, bbox: startedFrom(to, from, to.bboxOrigin) ?? to.bbox } : to;
}
export function setSize(width: number, height: number) {
  const d = act().doc; if (width !== d.width || height !== d.height) act().edit(() => resized(d, width, height));
}
export function fillWindow() {
  const s = act(), to = windowSize(s.room); if (!s.room.w) return;
  setSize(to.width, to.height); s.set({ screen: sizeKey(to), sheet: false });
}
/** A map that fills the window goes on filling it when the window changes. That is not an edit, so undo skips it. */
export function followWindow() {
  const s = act(), to = windowSize(s.room), screen = sizeKey(to); if (!isFull(s) || screen === s.screen) return;
  const fit = (d: Doc) => sizeKey(d) === s.screen ? resized(d, to.width, to.height) : d, doc = fit(s.doc);
  s.set({ doc, echo: doc, past: s.past.map(fit), future: s.future.map(fit), screen });
}
export { WORLD };

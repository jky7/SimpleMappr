import { create } from 'zustand';
import { act, useStore } from './store';
import { previewForm } from './document';
import { frameOf, settled } from './geo';
import { previewScale, renderMap, type Rendered } from './api';
import type { Doc } from './types';

import { rememberFrame, surroundingFrame, type Picture } from './pictures';
export { placePicture, rememberFrame, visibleRecent, type Picture, type Placement } from './pictures';

type View = {
  picture: Picture | null; recent: Picture[]; styleKey: string; around: Picture | null; legend: string | null; scalebar: string | null; badDrawings: string[];
  busy: boolean; error: string; detailed: boolean;
  /** The window around the figure, in map pixels, as distances from the figure's centre. */
  reach: { x: number; y: number }; surroundings: boolean;
};
const wanted = () => { try { return localStorage.getItem('simplemappr.canvas.surroundings') !== 'off'; } catch { return true; } };
export const useView = create<View>(() => ({ picture: null, recent: [], styleKey: '', around: null, legend: null, scalebar: null, badDrawings: [], busy: false, error: '', detailed: false, reach: { x: 0, y: 0 }, surroundings: wanted() }));
export function showSurroundings(on: boolean) {
  try { localStorage.setItem('simplemappr.canvas.surroundings', on ? 'on' : 'off'); } catch { /* private window */ }
  const prevAround = useView.getState().around?.src;
  useView.setState(on ? { surroundings: true } : { surroundings: false, around: null });
  if (!on) revokeSoon(prevAround);
  if (on) later();
}

const VIEW_FIELDS = ['bbox_map', 'projection_map', 'origin_map'] as const;


/** Everything about a map preview except its viewport bounds. */
export function styleKey(form: URLSearchParams, scale = 1): string {
  const copy = new URLSearchParams(form);
  for (const k of VIEW_FIELDS) copy.delete(k);
  return scale > 1.01 ? `${copy.toString()}|${scale.toFixed(2)}` : copy.toString();
}

let sent = '', running: AbortController | null = null, timer = 0, idle = 0, wide: AbortController | null = null, wideKey = '';
const revokeNow = (url?: string | null) => { if (url?.startsWith('blob:')) URL.revokeObjectURL(url); };
const revokeSoon = (url?: string | null) => { if (url?.startsWith('blob:')) window.setTimeout(() => URL.revokeObjectURL(url), 1000); };
const load = async (src: string) => { const i = new Image(); i.src = src; await i.decode(); };
const text = (v: unknown) => v === null || v === undefined || v === false ? '' : String(v);
const list = (s: string) => { const d = new DOMParser().parseFromString(s, 'text/html'); return s ? s.split('<br />').map(x => { d.body.innerHTML = x; return d.body.textContent ?? ''; }) : []; };

/** Commit a decoded server frame into view state and schedule revocation of any evicted blob URLs. */
function commitFrame(r: Rendered, pending: boolean, nextStyle: string, scale = 1) {
  const origin = text(r.rendered_origin), rotation = Number(r.rendered_rotation) || 0, detailed = Boolean(r.relief_source);
  const prev = useView.getState();
  const next: Picture = { src: r.mapOutputImage, w: r.size[0], h: r.size[1], frame: { w: r.size[0], h: r.size[1], bbox: r.rendered_bbox, projection: r.rendered_projection, origin, rotation }, interim: pending || undefined, scale: scale > 1.01 ? scale : undefined };
  const sameStyle = prev.styleKey === nextStyle;
  const { recent, evicted } = rememberFrame(prev.recent, prev.picture, next, sameStyle);
  const dropAround = detailed || !sameStyle;
  const prevAround = dropAround ? prev.around?.src : null;
  useView.setState({
    picture: next,
    recent,
    styleKey: nextStyle,
    around: dropAround ? null : prev.around,
    legend: r.legend_url, scalebar: r.scalebar_url, badDrawings: list(r.bad_drawings), busy: pending, error: '', detailed,
  });
  for (const url of evicted) revokeSoon(url);
  if (prevAround) revokeSoon(prevAround);
  return { origin, rotation };
}

/** Draws the current map, unless this exact map is already drawn or on its way. */
async function draw(again = false) {
  const doc = act().doc, form = previewForm(doc), scale = previewScale(doc.width, doc.height), key = `${form.toString()}|${scale}`, nextStyle = styleKey(form, scale);
  if (key === sent && !again) return;
  sent = key; running?.abort(); wide?.abort(); clearTimeout(idle);
  const mine = running = new AbortController();
  const before = useView.getState();
  if (before.recent.length && before.styleKey !== nextStyle) {
    const stale = before.recent.map(p => p.src);
    useView.setState({ busy: true, recent: [] });
    for (const url of stale) revokeSoon(url);
  } else {
    useView.setState({ busy: true });
  }
  const wantsFast = Boolean(doc.on.relief || doc.on.reliefgrey || doc.on.reliefgreyalt);
  let loadedSrc: string | null = null;
  try {
    let r: Rendered = await renderMap(form, mine.signal, { fastRelief: wantsFast, scale });
    loadedSrc = r.mapOutputImage;
    if (!Array.isArray(r.size) || !r.mapOutputImage) throw new Error();
    await load(r.mapOutputImage);
    if (mine.signal.aborted) { revokeNow(loadedSrc); return; }
    loadedSrc = null;

    const pending = Boolean(r.detailed_pending);
    let { origin, rotation } = commitFrame(r, pending, nextStyle, scale);
    // Settle the view immediately so panning/zooming stays responsive even while hi-res terrain loads.
    act().settle(doc, r.rendered_bbox, r.rendered_projection, origin, rotation);
    const afterFirst = act().doc, echoFirst: Doc = { ...doc, bbox: r.rendered_bbox, bboxProjection: r.rendered_projection, bboxOrigin: origin, rotation };
    if (previewForm(afterFirst).toString() === previewForm(echoFirst).toString()) sent = `${previewForm(afterFirst).toString()}|${scale}`;
    else { schedule(); return; }

    if (pending) {
      r = await renderMap(form, mine.signal, { scale });
      loadedSrc = r.mapOutputImage;
      if (!Array.isArray(r.size) || !r.mapOutputImage) throw new Error();
      await load(r.mapOutputImage);
      if (mine.signal.aborted) { revokeNow(loadedSrc); return; }
      loadedSrc = null;
      ({ origin, rotation } = commitFrame(r, false, nextStyle, scale));
      act().settle(afterFirst, r.rendered_bbox, r.rendered_projection, origin, rotation);
      const now = act().doc, echo: Doc = { ...afterFirst, bbox: r.rendered_bbox, bboxProjection: r.rendered_projection, bboxOrigin: origin, rotation };
      if (previewForm(now).toString() === previewForm(echo).toString()) sent = `${previewForm(now).toString()}|${scale}`; else schedule();
    }
    later();
  } catch (e) {
    revokeNow(loadedSrc);
    if (mine.signal.aborted) return;
    useView.setState({ busy: false, error: (e as Error).message || 'error' });
  }
}
export const retry = () => void draw(true);
function schedule() {
  clearTimeout(timer);
  const s = act(); if (s.moving) return;
  timer = window.setTimeout(() => void draw(), s.stamp.key && Date.now() - s.stamp.at < 100 ? 300 : 10);
}

/** Once the figure is up and nobody is touching it, draw what lies around it, at the same scale. */
export function later() { clearTimeout(idle); idle = window.setTimeout(() => void drawAround(), 450); }
async function drawAround() {
  const v = useView.getState(), d = act().doc, p = v.picture, w = 2 * Math.ceil(v.reach.x), h = 2 * Math.ceil(v.reach.y);
  if (!v.surroundings || v.detailed || v.busy || act().moving || !p || !settled(d)) return;
  const outer = surroundingFrame(frameOf(d), w, h); if (!outer) return;
  const { w: W, h: H, bbox } = outer;
  const form = previewForm({ ...d, width: W, height: H, bbox }), scale = previewScale(W, H), key = `${form.toString()}|${scale}`; if (key === wideKey && v.around) return;
  wide?.abort(); const mine = wide = new AbortController();
  let aroundSrc: string | null = null;
  try {
    const r = await renderMap(form, mine.signal, { scale }); aroundSrc = r.mapOutputImage; await load(r.mapOutputImage);
    if (mine.signal.aborted) { revokeNow(aroundSrc); return; }
    aroundSrc = null;
    const prevAround = useView.getState().around?.src;
    wideKey = key; useView.setState({ around: { src: r.mapOutputImage, w: W, h: H, frame: { ...frameOf(d), w: W, h: H, bbox } } });
    if (prevAround && prevAround !== r.mapOutputImage) revokeSoon(prevAround);
  } catch {
    revokeNow(aroundSrc);
    if (!mine.signal.aborted) { const prev = useView.getState().around?.src; useView.setState({ around: null }); revokeSoon(prev); }
  }
}

export function startRendering() {
  useStore.subscribe((s, before) => { if (s.doc !== before.doc || s.moving !== before.moving) schedule(); });
  const watchDpr = () => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mq.addEventListener('change', () => { schedule(); watchDpr(); }, { once: true });
  };
  watchDpr();
  void draw();
}

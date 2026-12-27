import { create } from 'zustand';
import { act, useStore } from './store';
import { previewForm } from './document';
import { frameOf, mapping, settled, type Frame, type Mapping } from './geo';
import { previewScale, renderMap, type Rendered } from './api';
import type { Doc } from './types';

/** An image the server drew, and exactly which piece of ground it shows. */
export type Picture = { src: string; w: number; h: number; frame: Frame; interim?: boolean; scale?: number };
export type Placement = { left: number; top: number; k: number; off: boolean };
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
const MAX_RECENT = 12, MAX_RECENT_PIXELS = 24_000_000, SAME_SCALE = 0.05, MIN_K = 0.25, MAX_K = 8;

/** Everything about a map preview except its viewport bounds. */
export function styleKey(form: URLSearchParams, scale = 1): string {
  const copy = new URLSearchParams(form);
  for (const k of VIEW_FIELDS) copy.delete(k);
  return scale > 1.01 ? `${copy.toString()}|${scale.toFixed(2)}` : copy.toString();
}

/** Where a server image belongs right now: in place, or moved and scaled with an unfinished drag or zoom. */
export function placePicture(p: Picture, frame: Pick<Frame, 'projection' | 'origin' | 'rotation'>, m: Mapping, still: boolean): Placement {
  const f = p.frame; if (still || f.projection !== frame.projection || f.origin !== frame.origin || f.rotation !== frame.rotation) return { left: 0, top: 0, k: 1, off: !still };
  const from = mapping(f), k = from.cs / m.cs, half = frame.rotation ? 0 : .5, [x, y] = m.fromGround(from.cx, from.cy), left = x + half - p.w * k / 2, top = y + half - p.h * k / 2;
  return Math.abs(k - 1) < 1e-5 && Math.abs(left - Math.round(left)) < .02 && Math.abs(top - Math.round(top)) < .02 ? { left: Math.round(left), top: Math.round(top), k: 1, off: false } : { left, top, k, off: false };
}

function nearFrame(a: Picture, b: Picture): boolean {
  if (a.frame.bbox === b.frame.bbox && a.w === b.w && a.h === b.h) return true;
  if (a.w !== b.w || a.h !== b.h || a.frame.projection !== b.frame.projection || a.frame.origin !== b.frame.origin || a.frame.rotation !== b.frame.rotation) return false;
  const ma = mapping(a.frame), mb = mapping(b.frame), k = ma.cs / mb.cs;
  if (!(Math.abs(k - 1) <= 0.01)) return false;
  const [x, y] = mb.fromGround(ma.cx, ma.cy), half = b.frame.rotation ? 0 : .5;
  return Math.abs(x + half - b.w / 2) <= b.w * 0.04 && Math.abs(y + half - b.h / 2) <= b.h * 0.04;
}

/** Update the bounded ring of recent frames when `next` replaces `prev`, returning any blob URLs to revoke. */
export function rememberFrame(recent: Picture[], prev: Picture | null, next: Picture, sameStyle: boolean): { recent: Picture[]; evicted: string[] } {
  if (!sameStyle) return { recent: [], evicted: [...recent.map(p => p.src), ...(prev ? [prev.src] : [])].filter(u => u !== next.src) };
  const evicted: string[] = [];
  let list = recent.filter(q => {
    const exact = q.frame.bbox === next.frame.bbox && q.w === next.w && q.h === next.h;
    const superseded = Boolean(q.interim) && !next.interim && nearFrame(q, next);
    if (exact || superseded) { evicted.push(q.src); return false; }
    return true;
  });
  if (prev && prev.src !== next.src) {
    const exact = prev.frame.bbox === next.frame.bbox && prev.w === next.w && prev.h === next.h;
    const superseded = Boolean(prev.interim) && !next.interim && nearFrame(prev, next);
    if (exact || superseded) {
      evicted.push(prev.src);
    } else {
      list = list.filter(q => {
        if ((!prev.interim || q.interim) && nearFrame(q, prev)) { evicted.push(q.src); return false; }
        return true;
      });
      list.push(prev);
    }
  }
  const pixelCount = (p: Picture) => { const s = p.scale ?? 1; return Math.round(p.w * s) * Math.round(p.h * s); };
  let pixels = list.reduce((sum, p) => sum + pixelCount(p), 0);
  while (list.length > MAX_RECENT || (list.length > 1 && pixels > MAX_RECENT_PIXELS)) {
    const dropped = list.shift()!;
    pixels -= pixelCount(dropped);
    evicted.push(dropped.src);
  }
  const kept = new Set([next.src, ...list.map(p => p.src)]);
  return { recent: list, evicted: [...new Set(evicted)].filter(u => !kept.has(u)) };
}

/** Cached frames that intersect the current viewport, ordered back-to-front so same-scale and newer frames sit on top. */
export function visibleRecent(recent: Picture[], frame: Frame, m: Mapping): { p: Picture; at: Placement }[] {
  const items: { p: Picture; at: Placement; i: number; tier: number }[] = [];
  for (let i = 0; i < recent.length; i++) {
    const p = recent[i], at = placePicture(p, frame, m, false);
    if (at.off || !(at.k >= MIN_K && at.k <= MAX_K) || !Number.isFinite(at.left) || !Number.isFinite(at.top)) continue;
    if (at.left >= frame.w || at.top >= frame.h || at.left + p.w * at.k <= 0 || at.top + p.h * at.k <= 0) continue;
    const tier = Math.abs(Math.log(at.k)) <= SAME_SCALE ? 2 : at.k > 1 ? 0 : 1;
    items.push({ p, at, i, tier });
  }
  items.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.tier === 0 && Math.abs(a.at.k - b.at.k) > 1e-4) return b.at.k - a.at.k;
    if (a.tier === 1 && Math.abs(a.at.k - b.at.k) > 1e-4) return a.at.k - b.at.k;
    if (Boolean(a.p.interim) !== Boolean(b.p.interim)) return a.p.interim ? -1 : 1;
    return a.i - b.i;
  });
  return items;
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
  // Skip surroundings when detailed close-zoom terrain is active or the surrounding frame would exceed ~2.4 MP.
  if (!v.surroundings || v.detailed || v.busy || act().moving || !p || !settled(d) || w > 2400 || h > 2400 || w * h > 2400000 || (w <= d.width + 8 && h <= d.height + 8)) return;
  // Same parity as the figure, so that both images fall on the same pixels.
  const W = Math.max(d.width, w + (w + d.width) % 2), H = Math.max(d.height, h + (h + d.height) % 2), m = mapping(frameOf(d)), hw = m.cs * (W - 1) / 2, hh = m.cs * (H - 1) / 2;
  const bbox = [m.cx - hw, m.cy - hh, m.cx + hw, m.cy + hh].map(n => n.toFixed(10)).join(',');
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

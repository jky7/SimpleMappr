import { create } from 'zustand';
import { act, useStore } from './store';
import { previewForm } from './document';
import { frameOf, mapping, settled, type Frame } from './geo';
import { renderMap, type Rendered } from './api';
import type { Doc } from './types';

/** An image the server drew, and exactly which piece of ground it shows. */
export type Picture = { src: string; w: number; h: number; frame: Frame };
type View = {
  picture: Picture | null; around: Picture | null; legend: string | null; scalebar: string | null; badDrawings: string[];
  busy: boolean; error: string; detailed: boolean;
  /** The window around the figure, in map pixels, as distances from the figure's centre. */
  reach: { x: number; y: number }; surroundings: boolean;
};
const wanted = () => { try { return localStorage.getItem('simplemappr.canvas.surroundings') !== 'off'; } catch { return true; } };
export const useView = create<View>(() => ({ picture: null, around: null, legend: null, scalebar: null, badDrawings: [], busy: false, error: '', detailed: false, reach: { x: 0, y: 0 }, surroundings: wanted() }));
export function showSurroundings(on: boolean) {
  try { localStorage.setItem('simplemappr.canvas.surroundings', on ? 'on' : 'off'); } catch { /* private window */ }
  const prevAround = useView.getState().around?.src;
  useView.setState(on ? { surroundings: true } : { surroundings: false, around: null });
  if (!on) revokeSoon(prevAround);
  if (on) later();
}

let sent = '', running: AbortController | null = null, timer = 0, idle = 0, wide: AbortController | null = null, wideKey = '';
const revokeNow = (url?: string | null) => { if (url?.startsWith('blob:')) URL.revokeObjectURL(url); };
const revokeSoon = (url?: string | null) => { if (url?.startsWith('blob:')) window.setTimeout(() => URL.revokeObjectURL(url), 1000); };
const load = async (src: string) => { const i = new Image(); i.src = src; await i.decode(); };
const text = (v: unknown) => v === null || v === undefined || v === false ? '' : String(v);
const list = (s: string) => { const d = new DOMParser().parseFromString(s, 'text/html'); return s ? s.split('<br />').map(x => { d.body.innerHTML = x; return d.body.textContent ?? ''; }) : []; };

/** Commit a decoded server frame into view state and schedule revocation of any replaced blob URL. */
function commitFrame(r: Rendered, pending: boolean) {
  const origin = text(r.rendered_origin), rotation = Number(r.rendered_rotation) || 0, detailed = Boolean(r.relief_source);
  const prev = useView.getState();
  const prevPic = prev.picture?.src, prevAround = detailed ? prev.around?.src : null;
  useView.setState({
    picture: { src: r.mapOutputImage, w: r.size[0], h: r.size[1], frame: { w: r.size[0], h: r.size[1], bbox: r.rendered_bbox, projection: r.rendered_projection, origin, rotation } },
    around: detailed ? null : prev.around,
    legend: r.legend_url, scalebar: r.scalebar_url, badDrawings: list(r.bad_drawings), busy: pending, error: '', detailed,
  });
  if (prevPic && prevPic !== r.mapOutputImage) revokeSoon(prevPic);
  if (prevAround) revokeSoon(prevAround);
  return { origin, rotation };
}

/** Draws the current map, unless this exact map is already drawn or on its way. */
async function draw(again = false) {
  const doc = act().doc, form = previewForm(doc), key = form.toString();
  if (key === sent && !again) return;
  sent = key; running?.abort(); wide?.abort(); clearTimeout(idle);
  const mine = running = new AbortController(); useView.setState({ busy: true });
  const wantsFast = Boolean(doc.on.relief || doc.on.reliefgrey || doc.on.reliefgreyalt);
  let loadedSrc: string | null = null;
  try {
    let r: Rendered = await renderMap(form, mine.signal, { fastRelief: wantsFast });
    loadedSrc = r.mapOutputImage;
    if (!Array.isArray(r.size) || !r.mapOutputImage) throw new Error();
    await load(r.mapOutputImage);
    if (mine.signal.aborted) { revokeNow(loadedSrc); return; }
    loadedSrc = null;

    const pending = Boolean(r.detailed_pending);
    let { origin, rotation } = commitFrame(r, pending);
    // Settle the view immediately so panning/zooming stays responsive even while hi-res terrain loads.
    act().settle(doc, r.rendered_bbox, r.rendered_projection, origin, rotation);
    const afterFirst = act().doc, echoFirst: Doc = { ...doc, bbox: r.rendered_bbox, bboxProjection: r.rendered_projection, bboxOrigin: origin, rotation };
    if (previewForm(afterFirst).toString() === previewForm(echoFirst).toString()) sent = previewForm(afterFirst).toString();
    else { schedule(); return; }

    if (pending) {
      r = await renderMap(form, mine.signal);
      loadedSrc = r.mapOutputImage;
      if (!Array.isArray(r.size) || !r.mapOutputImage) throw new Error();
      await load(r.mapOutputImage);
      if (mine.signal.aborted) { revokeNow(loadedSrc); return; }
      loadedSrc = null;
      ({ origin, rotation } = commitFrame(r, false));
      act().settle(afterFirst, r.rendered_bbox, r.rendered_projection, origin, rotation);
      const now = act().doc, echo: Doc = { ...afterFirst, bbox: r.rendered_bbox, bboxProjection: r.rendered_projection, bboxOrigin: origin, rotation };
      if (previewForm(now).toString() === previewForm(echo).toString()) sent = previewForm(now).toString(); else schedule();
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
  const form = previewForm({ ...d, width: W, height: H, bbox }), key = form.toString(); if (key === wideKey && v.around) return;
  wide?.abort(); const mine = wide = new AbortController();
  let aroundSrc: string | null = null;
  try {
    const r = await renderMap(form, mine.signal); aroundSrc = r.mapOutputImage; await load(r.mapOutputImage);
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
  void draw();
}

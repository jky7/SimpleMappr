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
  useView.setState(on ? { surroundings: true } : { surroundings: false, around: null }); if (on) later();
}

let sent = '', running: AbortController | null = null, timer = 0, idle = 0, wide: AbortController | null = null, wideKey = '';
const load = async (src: string) => { const i = new Image(); i.src = src; await i.decode(); };
const text = (v: unknown) => v === null || v === undefined || v === false ? '' : String(v);
const list = (s: string) => { const d = new DOMParser().parseFromString(s, 'text/html'); return s ? s.split('<br />').map(x => { d.body.innerHTML = x; return d.body.textContent ?? ''; }) : []; };

/** Draws the current map, unless this exact map is already drawn or on its way. */
async function draw(again = false) {
  const doc = act().doc, form = previewForm(doc), key = form.toString();
  if (key === sent && !again) return;
  sent = key; running?.abort(); wide?.abort(); clearTimeout(idle);
  const mine = running = new AbortController(); useView.setState({ busy: true });
  try {
    const r: Rendered = await renderMap(form, mine.signal);
    if (!Array.isArray(r.size) || !r.mapOutputImage) throw new Error();
    await load(r.mapOutputImage);
    if (mine.signal.aborted) return;
    const origin = text(r.rendered_origin), rotation = Number(r.rendered_rotation) || 0, detailed = Boolean(r.relief_source);
    useView.setState({
      picture: { src: r.mapOutputImage, w: r.size[0], h: r.size[1], frame: { w: r.size[0], h: r.size[1], bbox: r.rendered_bbox, projection: r.rendered_projection, origin, rotation } },
      around: detailed ? null : useView.getState().around,
      legend: r.legend_url, scalebar: r.scalebar_url, badDrawings: list(r.bad_drawings), busy: false, error: '', detailed,
    });
    // The answer names the view that was drawn. Remember it, and that it needs no second drawing.
    act().settle(doc, r.rendered_bbox, r.rendered_projection, origin, rotation);
    const now = act().doc, echo: Doc = { ...doc, bbox: r.rendered_bbox, bboxProjection: r.rendered_projection, bboxOrigin: origin, rotation };
    if (previewForm(now).toString() === previewForm(echo).toString()) sent = previewForm(now).toString(); else schedule();
    later();
  } catch (e) {
    if (mine.signal.aborted) return;
    useView.setState({ busy: false, error: (e as Error).message || 'error' });
  }
}
export const retry = () => void draw(true);
function schedule() {
  clearTimeout(timer);
  const s = act(); if (s.moving) return;
  timer = window.setTimeout(() => void draw(), s.stamp.key && Date.now() - s.stamp.at < 100 ? 300 : 40);
}

/** Once the figure is up and nobody is touching it, draw what lies around it, at the same scale. */
export function later() { clearTimeout(idle); idle = window.setTimeout(() => void drawAround(), 800); }
async function drawAround() {
  const v = useView.getState(), d = act().doc, p = v.picture, w = 2 * Math.ceil(v.reach.x), h = 2 * Math.ceil(v.reach.y);
  // Skip surroundings when detailed close-zoom terrain is active or the surrounding frame would exceed ~2.4 MP.
  if (!v.surroundings || v.detailed || v.busy || act().moving || !p || !settled(d) || w > 2400 || h > 2400 || w * h > 2400000 || (w <= d.width + 8 && h <= d.height + 8)) return;
  // Same parity as the figure, so that both images fall on the same pixels.
  const W = Math.max(d.width, w + (w + d.width) % 2), H = Math.max(d.height, h + (h + d.height) % 2), m = mapping(frameOf(d)), hw = m.cs * (W - 1) / 2, hh = m.cs * (H - 1) / 2;
  const bbox = [m.cx - hw, m.cy - hh, m.cx + hw, m.cy + hh].map(n => n.toFixed(10)).join(',');
  const form = previewForm({ ...d, width: W, height: H, bbox }), key = form.toString(); if (key === wideKey && v.around) return;
  wide?.abort(); const mine = wide = new AbortController();
  try {
    const r = await renderMap(form, mine.signal); await load(r.mapOutputImage);
    if (mine.signal.aborted) return;
    wideKey = key; useView.setState({ around: { src: r.mapOutputImage, w: W, h: H, frame: { ...frameOf(d), w: W, h: H, bbox } } });
  } catch { if (!mine.signal.aborted) useView.setState({ around: null }); }
}

export function startRendering() {
  useStore.subscribe((s, before) => { if (s.doc !== before.doc || s.moving !== before.moving) schedule(); });
  void draw();
}

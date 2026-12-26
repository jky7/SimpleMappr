import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, List, Ruler, X } from 'lucide-react';
import { act, fillWindow, followWindow, isFull, setSize, useDoc, useStore, windowSize, zoomBy } from './store';
import { useView, retry, later, type Picture } from './render';
import { frameOf, mapping, panned, settled, type Mapping, type XY } from './geo';
import { addPoint, finishDrawing, shadeAt, type RegionLevel } from './actions';
import { readRows } from './coords';
import { mmToPx, pxToMm } from './document';
import { Btn, NumberField, Pop, Spinner, cx } from './ui';
import { num, t } from './i18n';
import type { Doc } from './types';

export const sizes = () => [
  { name: t('Standard'), w: 900, h: 450 }, { name: t('One column'), w: mmToPx(85), h: mmToPx(72) }, { name: t('One and a half columns'), w: mmToPx(114), h: mmToPx(86) },
  { name: t('Two columns'), w: 900, h: mmToPx(102) }, { name: t('Full page'), w: 900, h: mmToPx(230) }, { name: t('Slide'), w: mmToPx(254), h: mmToPx(143) },
];
const mm = (px: number) => Math.round(pxToMm(px));
export function SizePicker() {
  const w = useDoc(d => d.width), h = useDoc(d => d.height), full = useStore(isFull), room = windowSize(useStore(s => s.room)), icon = 30 / Math.max(room.width, room.height, 1);
  return <><div className="sizes" role="radiogroup" aria-label={t('Map size')}><button type="button" role="radio" className="full" aria-checked={full} onClick={fillWindow}><i style={{ width: room.width * icon, height: room.height * icon }} /><span><b>{t('Full screen')}</b><small>{t('Fills this window, {w} × {h} px', { w: room.width, h: room.height })}</small></span></button>
    {sizes().map(s => <button key={s.name} type="button" role="radio" aria-checked={!full && s.w === w && s.h === h} onClick={() => setSize(s.w, s.h)}><i style={{ width: s.w / 34, height: s.h / 34 }} /><span><b>{s.name}</b><small>{mm(s.w)} × {mm(s.h)} mm</small></span></button>)}</div>
    <div className="pair"><NumberField label={t('Width')} unit="mm" value={mm(w)} min={20} max={600} onChange={v => setSize(mmToPx(v), h)} /><NumberField label={t('Height')} unit="mm" value={mm(h)} min={20} max={600} onChange={v => setSize(w, mmToPx(v))} /></div></>;
}

/** Where a server image belongs right now: in place, or moved and scaled with an unfinished drag or zoom. */
function placed(p: Picture, doc: Doc, m: Mapping, still: boolean) {
  const f = p.frame; if (still || f.projection !== doc.projection || f.origin !== doc.origin || f.rotation !== doc.rotation) return { left: 0, top: 0, k: 1, off: !still };
  const from = mapping(f), k = from.cs / m.cs, half = doc.rotation ? 0 : .5, [x, y] = m.fromGround(from.cx, from.cy), left = x + half - p.w * k / 2, top = y + half - p.h * k / 2;
  return Math.abs(k - 1) < 1e-5 && Math.abs(left - Math.round(left)) < .02 && Math.abs(top - Math.round(top)) < .02 ? { left: Math.round(left), top: Math.round(top), k: 1, off: false } : { left, top, k, off: false };
}
const Shot = ({ p, at, className }: { p: Picture; at: { left: number; top: number; k: number }; className: string }) => <img className={className} src={p.src} alt="" width={p.w} height={p.h} draggable={false} style={{ left: 0, top: 0, transform: at.left || at.top || at.k !== 1 ? `translate(${at.left}px,${at.top}px) scale(${at.k})` : undefined }} />;

type Hit = { id: string; line: number; title: string; x: number; y: number; lat: number; lon: number; r: number };
/** The room the map keeps free for the bars and the sidebar. */
export type Inset = { l: number; r: number; t: number; b: number };
let resting = 0;
/** Treats a burst of small moves (wheel turns, arrow keys) as one, so that one drawing follows it. */
export function nudge(fn: () => void) { act().set({ moving: true }); fn(); clearTimeout(resting); resting = window.setTimeout(() => act().set({ moving: false }), 220); }

/** `edge` is where the sidebar ends. The sidebar may cover the map, but the controls below the map move out of its way. */
export function Stage({ inset, edge, shape, level, corners, setCorners, narrow }: { inset: Inset; edge: number; shape: 'POLYGON' | 'LINESTRING'; level: RegionLevel; corners: XY[]; setCorners: (c: XY[]) => void; narrow: boolean }) {
  const root = useRef<HTMLDivElement>(null), read = useRef<HTMLSpanElement>(null), box = useStore(s => s.room), full = useStore(isFull), [tip, setTip] = useState<{ x: number; y: number; hit: Hit } | null>(null);
  const doc = useStore(s => s.doc), tool = useStore(s => s.tool), hover = useStore(s => s.hover), focus = useStore(s => s.focus), v = useView();
  const [draft, setDraft] = useState<[number, number, number, number] | null>(null), [fresh, setFresh] = useState<XY[]>([]), [working, setWorking] = useState<XY | null>(null), [legendH, setLegendH] = useState(0);
  useLayoutEffect(() => { const o = new ResizeObserver(([e]) => act().set({ room: { w: e.contentRect.width, h: e.contentRect.height } })); o.observe(root.current!); return () => o.disconnect(); }, []);
  useEffect(() => { const wait = window.setTimeout(followWindow, 150); return () => clearTimeout(wait); }, [box, full]);
  useEffect(() => setFresh([]), [v.picture]);
  useEffect(() => { if (tool !== 'crop') setDraft(null); }, [tool]);

  const strip = 44, W = doc.width, H = doc.height, aw = Math.max(120, box.w - inset.l - inset.r), ah = Math.max(100, box.h - inset.t - inset.b - strip);
  const s = full ? 1 : Math.min(1, aw / W, ah / H), left = full ? Math.max(0, Math.round((box.w - W) / 2)) : Math.round(inset.l + (aw - W * s) / 2), top = full ? Math.max(0, Math.round((box.h - H) / 2)) : Math.round(inset.t + (ah - H * s) / 2);
  const ready = settled(doc), m = useMemo(() => mapping(frameOf(doc)), [doc.bbox, doc.width, doc.height, doc.projection, doc.origin, doc.rotation]);
  const half = doc.rotation ? 0 : .5, out = (x: number, y: number): XY => [left + (x + half) * s, top + (y + half) * s], into = (e: { clientX: number; clientY: number }): XY => { const r = root.current!.getBoundingClientRect(); return [(e.clientX - r.left - left) / s - half, (e.clientY - r.top - top) / s - half]; };
  const reachX = narrow ? 0 : Math.max(left + W * s / 2, box.w - left - W * s / 2) / s, reachY = narrow ? 0 : Math.max(top + H * s / 2, box.h - top - H * s / 2) / s;
  useEffect(() => { useView.setState({ reach: { x: reachX, y: reachY } }); if (box.w) later(); }, [Math.ceil(reachX), Math.ceil(reachY)]);

  // Built only when the pointer needs it: thousands of records should not slow a drag.
  const hits = useMemo(() => { let all: Hit[] | null = null; return () => all ??= !ready ? [] : doc.points.flatMap(l => readRows(l.data).flatMap(r => { const p = r.error ? null : m.toPixel(r.lon!, r.lat!); return p ? [{ id: l.id, line: r.line, title: l.title, x: p[0], y: p[1], lat: r.lat!, lon: r.lon!, r: Math.max(7, l.size / 2 + 3) }] : []; })); }, [doc.points, m, ready]);
  const near = ([x, y]: XY, all = hits()): Hit | null => { let best: Hit | null = null, d = Infinity; for (const h of all) { const q = Math.hypot(h.x - x, h.y - y); if (q < h.r / s && q < d) { best = h; d = q; } } return best; };

  const touch = useRef(new Map<number, XY>()), drag = useRef<{ x: number; y: number; moved: boolean; frame: ReturnType<typeof frameOf>; at: XY } | null>(null), pinch = useRef<{ d: number; mid: XY } | null>(null);
  const midpoint = () => { const [a, b] = [...touch.current.values()]; return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as XY }; };
  const down = (e: React.PointerEvent) => {
    if (e.button || (e.target as HTMLElement).closest('button,a,input,.strip')) return;
    root.current!.setPointerCapture(e.pointerId); touch.current.set(e.pointerId, [e.clientX, e.clientY]);
    if (touch.current.size === 2) { drag.current = null; setDraft(null); pinch.current = midpoint(); return; }
    drag.current = { x: e.clientX, y: e.clientY, moved: false, frame: frameOf(act().doc), at: into(e) };
  };
  const move = (e: React.PointerEvent) => {
    const at = into(e);
    if (read.current) { const p = ready ? m.toPlace(...at) : null; read.current.textContent = p && e.pointerType === 'mouse' ? `${p[1].toFixed(3)}, ${p[0].toFixed(3)}` : ''; }
    if (touch.current.has(e.pointerId)) touch.current.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch.current && touch.current.size === 2) {
      const now = midpoint(), was = pinch.current; pinch.current = now; if (!settled(act().doc)) return;
      act().set({ moving: true }); act().view(panned(frameOf(act().doc), (now.mid[0] - was.mid[0]) / s, (now.mid[1] - was.mid[1]) / s));
      zoomBy(now.d / was.d, into({ clientX: now.mid[0], clientY: now.mid[1] })); return;
    }
    const g = drag.current;
    if (!g) { const h = near(at), cur = act().hover; if (h?.id !== cur?.id || h?.line !== cur?.line) act().set({ hover: h && { id: h.id, line: h.line } }); setTip(h && { x: at[0], y: at[1], hit: h }); return; }
    if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 4) return;
    g.moved = true; setTip(null);
    if (tool === 'crop') { const c = (n: number, max: number) => Math.round(Math.min(max, Math.max(0, n))); setDraft([c(Math.min(g.at[0], at[0]), W), c(Math.min(g.at[1], at[1]), H), c(Math.max(g.at[0], at[0]), W), c(Math.max(g.at[1], at[1]), H)]); return; }
    if (!settled(act().doc)) return;
    if (!act().moving) act().set({ moving: true });
    act().view(panned(g.frame, (e.clientX - g.x) / s, (e.clientY - g.y) / s));
  };
  const up = (e: React.PointerEvent) => {
    touch.current.delete(e.pointerId); const g = drag.current;
    if (pinch.current) { if (touch.current.size < 2) { pinch.current = null; act().set({ moving: false }); } return; }
    drag.current = null; if (!g) return;
    if (g.moved) {
      if (tool === 'crop') { if (draft && draft[2] - draft[0] >= 10 && draft[3] - draft[1] >= 10) { act().edit(() => ({ crop: draft.join(',') })); act().set({ tool: 'move' }); } setDraft(null); return; }
      act().set({ moving: false }); return;
    }
    if (e.type === 'pointercancel') return;
    const at = into(e);
    if (tool === 'point') { const p = addPoint(...at); if (p) setFresh(f => [...f, p]); }
    else if (tool === 'region') { setWorking(at); void shadeAt(...at, level).finally(() => setWorking(null)); }
    else if (tool === 'draw') {
      const p = ready ? m.toPlace(...at) : null, first = corners[0] && m.toPixel(...corners[0]);
      if (first && corners.length > 2 && shape === 'POLYGON' && Math.hypot(first[0] - at[0], first[1] - at[1]) < 9 / s) { if (finishDrawing(shape, corners)) setCorners([]); }
      else if (p && !(e.detail > 1)) setCorners([...corners, p]);
    } else if (tool === 'move') { const h = near(at); act().set(h ? { sel: { kind: 'points', id: h.id }, focus: { id: h.id, line: h.line }, ...(act().tab === 'style' ? { tab: 'data' as const } : {}), sheet: narrow || full } : { focus: null }); }
  };
  useEffect(() => {
    const el = root.current!, wheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.strip')) return; e.preventDefault(); if (!settled(act().doc) || drag.current) return;
      const d = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 300 : e.deltaY, k = Math.exp(-Math.max(-240, Math.min(240, d)) * (e.ctrlKey ? .01 : .0028));
      setTip(null); nudge(() => zoomBy(k, into(e)));
    };
    el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel);
  });
  const key = (e: React.KeyboardEvent) => {
    if (e.target !== root.current || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (step && ready) { e.preventDefault(); nudge(() => act().view(panned(frameOf(act().doc), step[0] * W * .08, step[1] * H * .08))); }
  };

  const still = !!v.picture && ready && v.picture.frame.bbox === doc.bbox && v.picture.w === W && v.picture.h === H && v.picture.frame.projection === doc.projection;
  const here = v.picture && placed(v.picture, doc, m, still), around = v.around && ready ? placed(v.around, doc, m, false) : null, stale = !!here?.off;
  const spot = (h: { id: string; line: number } | null) => { const l = h && doc.points.find(x => x.id === h.id), r = l && readRows(l.data).find(x => x.line === h!.line), p = r && !r.error && ready ? m.toPixel(r.lon!, r.lat!) : null; return p && { p: out(...p), r: (l!.size / 2 + 5) * s }; };
  const ring = spot(hover), mark = spot(focus), crop = draft ?? (doc.crop ? doc.crop.split(',').map(Number) as [number, number, number, number] : null), line = corners.map(c => m.toPixel(...c)).filter((p): p is XY => !!p).map(p => out(...p));
  const roomBelow = box.h - (top + H * s) - inset.b - strip + 4, inlineLegend = !!v.legend && !narrow && legendH > 0 && legendH * s + 6 < roomBelow, sw = full ? box.w - 28 : Math.max(W * s, 340), sx = full ? 14 : Math.round(left + (W * s - sw) / 2);
  // On a map that fills the window the controls lie on it: beside the tools when there is room, otherwise above them.
  const sy = !full ? top + H * s + 8 : box.h - (box.w >= 1600 ? 55 : inset.b + 30);

  return <div ref={root} className="stage" data-tool={tool} data-over={!!hover && tool === 'move'} data-moving={drag.current?.moved} role="application" tabIndex={0} aria-label={t('Map. Arrow keys move it, plus and minus zoom.')} aria-busy={v.busy}
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => { setTip(null); if (act().hover && !drag.current) act().set({ hover: null }); if (read.current) read.current.textContent = ''; }} onKeyDown={key}
    onDoubleClick={e => { if ((e.target as HTMLElement).closest('button,.strip')) return; if (tool === 'move') { const at = into(e); nudge(() => zoomBy(e.shiftKey ? .5 : 2, at)); } if (tool === 'draw' && finishDrawing(shape, corners)) setCorners([]); }}>
    <div className="figure-space" style={{ left, top, width: W, height: H, transform: s < 1 ? `scale(${s})` : undefined }}>
      {v.around && around && !around.off && v.surroundings && <Shot p={v.around} at={around} className="shot around" />}
      <div className="figure" id="figure" data-stale={stale} data-ready={still && !v.busy} style={{ width: W, height: H }}>
        {v.around && around && !around.off && !still && <Shot p={v.around} at={around} className="shot" />}
        {v.picture && here && <Shot p={v.picture} at={here} className="shot picture" />}
      </div>
    </div>
    <svg className="overlay" width={box.w} height={box.h} aria-hidden="true">
      {full ? <rect className="edge in" x={1} y={1} width={Math.max(0, box.w - 2)} height={Math.max(0, box.h - 2)} /> : <rect className="edge" x={left - .5} y={top - .5} width={W * s + 1} height={H * s + 1} />}
      {crop && <g className="crop"><path fillRule="evenodd" d={`M${left} ${top}h${W * s}v${H * s}h${-W * s}zM${left + crop[0] * s} ${top + crop[1] * s}v${(crop[3] - crop[1]) * s}h${(crop[2] - crop[0]) * s}v${-(crop[3] - crop[1]) * s}z`} /><rect x={left + crop[0] * s} y={top + crop[1] * s} width={(crop[2] - crop[0]) * s} height={(crop[3] - crop[1]) * s} /></g>}
      {fresh.map((p, i) => { const q = m.toPixel(...p); return q && <circle key={i} className="fresh" cx={out(...q)[0]} cy={out(...q)[1]} r={5} />; })}
      {ring && <circle className="ring" cx={ring.p[0]} cy={ring.p[1]} r={ring.r} />}{mark && <circle className="ring on" cx={mark.p[0]} cy={mark.p[1]} r={mark.r} />}
      {line.length > 0 && <g className="draft"><path d={`M${line.map(p => p.join(' ')).join('L')}${shape === 'POLYGON' && line.length > 2 ? 'Z' : ''}`} data-area={shape === 'POLYGON'} />{line.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r={i === 0 ? 5.5 : 4} />)}</g>}
      {working && <circle className="ring wait" cx={out(...working)[0]} cy={out(...working)[1]} r={12} />}
    </svg>
    {crop && <div className="crop-tag" style={{ left: left + crop[0] * s, top: Math.max(36, top + crop[1] * s) }}>{t('Crop')} {mm(crop[2] - crop[0])} × {mm(crop[3] - crop[1])} mm{!draft && <button type="button" aria-label={t('Remove the crop')} onClick={() => act().edit(() => ({ crop: '' }))}><X size={13} /></button>}</div>}
    {tip && !drag.current && <div className="maptip" style={{ left: out(tip.x, 0)[0], top: out(0, tip.y)[1] }}><b>{tip.hit.title || t('Untitled layer')}</b><span>{num(+tip.hit.lat.toFixed(5))}, {num(+tip.hit.lon.toFixed(5))}</span></div>}
    <div className={cx('strip', full && 'on-map')} style={{ left: sx, top: sy, width: sw, paddingLeft: Math.max(0, edge - sx) }}>
      <Pop label={t('Map size')} side="top" w={340} trigger={<button type="button" className="strip-b"><Ruler size={15} /><span>{full ? t('Full screen') : `${mm(W)} × ${mm(H)} mm`}</span>{s < .995 && <small>{t('shown at {n}%', { n: Math.round(s * 100) })}</small>}</button>}><h3>{t('Map size')}</h3><SizePicker /><p className="quiet">{t('Text, lines and markers keep their printed size, so a smaller map has relatively larger symbols.')}</p></Pop>
      <span ref={read} className="readout" />{v.busy && <span className="busy"><Spinner />{t('Drawing')}</span>}<span className="gap" />
      {v.scalebar && <img className="scalebar" src={v.scalebar} alt={t('Scale bar')} style={{ zoom: s }} />}
      {v.legend && !inlineLegend && <Pop label={t('Legend')} side="top" align="end" w={0} className="fit" trigger={<button type="button" className="strip-b"><List size={15} /><span>{t('Legend')}</span></button>}><img src={v.legend} alt={t('Legend')} /></Pop>}
    </div>
    {v.legend && !narrow && <img className={cx('legend', !inlineLegend && 'vh')} src={v.legend} alt={t('Legend')} onLoad={e => setLegendH(e.currentTarget.naturalHeight)} style={{ right: box.w - left - W * s, top: top + H * s + strip + 4, transform: s < 1 ? `scale(${s})` : undefined }} />}
    {v.error && !v.busy && <div className="fault" role="alert" style={{ left: left + W * s / 2, top: full ? inset.t : top + 16 }}><AlertTriangle size={16} /><span>{v.error === 'error' ? t('The map could not be drawn.') : v.error}</span><Btn size="s" v="soft" onClick={retry}>{t('Try again')}</Btn></div>}
  </div>;
}

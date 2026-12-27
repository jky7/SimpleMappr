import type { Frame, Mapping, XY } from './geo';

type Ground = Omit<Mapping, 'toPixel' | 'toPlace'>;
export function groundMapping(f: Frame): Ground {
  const [x0, y0, x1, y1] = f.bbox.split(',').map(Number);
  const cs = Math.max((x1 - x0) / (f.w - 1), (y1 - y0) / (f.h - 1)), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const t = f.rotation * Math.PI / 180, cos = Math.cos(t), sin = Math.sin(t), half = f.rotation ? 0 : .5;
  const fromGround = (X: number, Y: number): XY => { const dx = (X - cx) / cs, dy = -(Y - cy) / cs; return [f.w / 2 + dx * cos - dy * sin - half, f.h / 2 + dx * sin + dy * cos - half]; };
  const toGround = (x: number, y: number): XY => { const u = x + half - f.w / 2, v = y + half - f.h / 2; return [cx + (u * cos + v * sin) * cs, cy - (-u * sin + v * cos) * cs]; };
  return {cs, cx, cy, fromGround, toGround};
}

export function surroundingFrame(d: Frame, w: number, h: number) {
  // Skip surroundings when detailed close-zoom terrain is active or the surrounding frame would exceed ~2.4 MP.
  if (w > 2400 || h > 2400 || w * h > 2400000 || (w <= d.w + 8 && h <= d.h + 8)) return;
  // Same parity as the figure, so that both images fall on the same pixels.
  const W = Math.max(d.w, w + (w + d.w) % 2), H = Math.max(d.h, h + (h + d.h) % 2), m = groundMapping(d), hw = m.cs * (W - 1) / 2, hh = m.cs * (H - 1) / 2;
  const bbox = [m.cx - hw, m.cy - hh, m.cx + hw, m.cy + hh].map(n => n.toFixed(10)).join(',');
  return { ...d, w: W, h: H, bbox };
}

/** An image the server drew, and exactly which piece of ground it shows. */
export type Picture = { src: string; w: number; h: number; frame: Frame; interim?: boolean; scale?: number };
export type Placement = { left: number; top: number; k: number; off: boolean };
const MAX_RECENT = 12, MAX_RECENT_PIXELS = 24_000_000, SAME_SCALE = 0.05, MIN_K = 0.25, MAX_K = 8;

/** Where a server image belongs right now: in place, or moved and scaled with an unfinished drag or zoom. */
export function placePicture(p: Picture, frame: Pick<Frame, 'projection' | 'origin' | 'rotation'>, m: Ground, still: boolean): Placement {
  const f = p.frame; if (still || f.projection !== frame.projection || f.origin !== frame.origin || f.rotation !== frame.rotation) return { left: 0, top: 0, k: 1, off: !still };
  const from = groundMapping(f), k = from.cs / m.cs, half = frame.rotation ? 0 : .5, [x, y] = m.fromGround(from.cx, from.cy), left = x + half - p.w * k / 2, top = y + half - p.h * k / 2;
  return Math.abs(k - 1) < 1e-5 && Math.abs(left - Math.round(left)) < .02 && Math.abs(top - Math.round(top)) < .02 ? { left: Math.round(left), top: Math.round(top), k: 1, off: false } : { left, top, k, off: false };
}

function nearFrame(a: Picture, b: Picture): boolean {
  if (a.frame.bbox === b.frame.bbox && a.w === b.w && a.h === b.h) return true;
  if (a.w !== b.w || a.h !== b.h || a.frame.projection !== b.frame.projection || a.frame.origin !== b.frame.origin || a.frame.rotation !== b.frame.rotation) return false;
  const ma = groundMapping(a.frame), mb = groundMapping(b.frame), k = ma.cs / mb.cs;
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
export function visibleRecent(recent: Picture[], frame: Frame, m: Ground): { p: Picture; at: Placement }[] {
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

export const degrees = (projection: string) => projection === 'epsg:4326';
/** Bounds for a map centred on a ground position at a ground size per pixel, in the server's own number format. */
export function boundsAt(f: Frame, cx: number, cy: number, cs: number): string {
  const [min, max, X, Y] = degrees(f.projection) ? [2e-5, 1.2, 180, 90] : [2, 1.3e5, 2e7, 2e7];
  cs = Math.min(max, Math.max(min, cs)); cx = Math.min(X, Math.max(-X, cx)); cy = Math.min(Y, Math.max(-Y, cy));
  const hw = cs * (f.w - 1) / 2, hh = cs * (f.h - 1) / 2;
  return [cx - hw, cy - hh, cx + hw, cy + hh].map(n => n.toFixed(10)).join(',');
}
// Invert a translate/scale around the image's top left to find the new ground centre.
export function transformed(f: Frame, dx: number, dy: number, k: number): string {
  const m = groundMapping(f), half = f.rotation ? 0 : .5;
  const [x, y] = m.toGround((f.w / 2 - dx) / k - half, (f.h / 2 - dy) / k - half);
  return boundsAt(f, x, y, m.cs / k);
}
export const panned = (f: Frame, dx: number, dy: number) => transformed(f, dx, dy, 1);
export function zoomed(f: Frame, k: number, x = f.w / 2 - (f.rotation ? 0 : .5), y = f.h / 2 - (f.rotation ? 0 : .5)): string {
  const half = f.rotation ? 0 : .5;
  return transformed(f, (x + half) * (1 - k), (y + half) * (1 - k), k);
}

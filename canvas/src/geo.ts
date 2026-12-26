import proj4, { type Converter } from 'proj4';
import { config } from './config';
import { ORIGINS } from './document';
import { goodRows } from './coords';
import type { Doc } from './types';

/* Where the server puts things. The server draws the map; this only answers "which place is under this pixel?" and
   "which bounds should I ask for next?", using the server's own projection strings and pixel arithmetic. */
export type Frame = { w: number; h: number; bbox: string; projection: string; origin: string; rotation: number };
export type XY = [number, number];
const GEO = '+proj=longlat +datum=WGS84 +no_defs';
const converters = new Map<string, Converter>();
function converter(projection: string, origin: string): Converter {
  const key = `${projection}|${origin}`; let c = converters.get(key);
  if (!c) {
    let def = config.projections.find(p => p.key === projection)?.proj ?? GEO;
    if (projection in ORIGINS && origin !== '') def = def.replace(/\+lon_0=\S+/, `+lon_0=${origin}`);
    c = proj4(GEO, def); converters.set(key, c);
  }
  return c;
}
export const frameOf = (d: Doc): Frame => ({ w: d.width, h: d.height, bbox: d.bbox, projection: d.projection, origin: d.origin, rotation: d.rotation });
/** Until the server has answered a projection change, the bounds are still measured in the old projection. */
export const settled = (d: Doc) => d.projection === d.bboxProjection && (d.origin === d.bboxOrigin || !(d.projection in ORIGINS));

export type Mapping = {
  cs: number; cx: number; cy: number;
  toPixel: (lon: number, lat: number) => XY | null; toPlace: (x: number, y: number) => XY | null;
  toGround: (x: number, y: number) => XY; fromGround: (X: number, Y: number) => XY;
};
export function mapping(f: Frame): Mapping {
  const [x0, y0, x1, y1] = f.bbox.split(',').map(Number), c = converter(f.projection, f.origin);
  const cs = Math.max((x1 - x0) / (f.w - 1), (y1 - y0) / (f.h - 1)), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const t = f.rotation * Math.PI / 180, cos = Math.cos(t), sin = Math.sin(t), half = f.rotation ? 0 : .5;
  const fromGround = (X: number, Y: number): XY => { const dx = (X - cx) / cs, dy = -(Y - cy) / cs; return [f.w / 2 + dx * cos - dy * sin - half, f.h / 2 + dx * sin + dy * cos - half]; };
  const toGround = (x: number, y: number): XY => { const u = x + half - f.w / 2, v = y + half - f.h / 2; return [cx + (u * cos + v * sin) * cs, cy - (-u * sin + v * cos) * cs]; };
  return {
    cs, cx, cy, fromGround, toGround,
    toPixel: (lon, lat) => { try { const [X, Y] = c.forward([lon, lat]); return Number.isFinite(X) && Number.isFinite(Y) ? fromGround(X, Y) : null; } catch { return null; } },
    toPlace: (x, y) => { try { const [lon, lat] = c.inverse(toGround(x, y)); return Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lon, lat] : null; } catch { return null; } },
  };
}

const degrees = (projection: string) => projection === 'epsg:4326';
/** Bounds for a map centred on a ground position at a ground size per pixel, in the server's own number format. */
export function boundsAt(f: Frame, cx: number, cy: number, cs: number): string {
  const [min, max, X, Y] = degrees(f.projection) ? [2e-5, 1.2, 180, 90] : [2, 1.3e5, 2e7, 2e7];
  cs = Math.min(max, Math.max(min, cs)); cx = Math.min(X, Math.max(-X, cx)); cy = Math.min(Y, Math.max(-Y, cy));
  const hw = cs * (f.w - 1) / 2, hh = cs * (f.h - 1) / 2;
  return [cx - hw, cy - hh, cx + hw, cy + hh].map(n => n.toFixed(10)).join(',');
}
export function panned(f: Frame, dx: number, dy: number): string {
  const m = mapping(f), h = f.rotation ? 0 : .5, [x, y] = m.toGround(f.w / 2 - dx - h, f.h / 2 - dy - h);
  return boundsAt(f, x, y, m.cs);
}
/** The same place in the middle at the same scale, measured from another central longitude. */
export function recentred(f: Frame, origin: string): string | null {
  const m = mapping(f), to = { ...f, origin };
  if (origin === f.origin) return boundsAt(to, m.cx, m.cy, m.cs);
  try { const [X, Y] = converter(f.projection, origin).forward(converter(f.projection, f.origin).inverse([m.cx, m.cy])); return Number.isFinite(X) && Number.isFinite(Y) ? boundsAt(to, X, Y, m.cs) : null; } catch { return null; }
}
/** Zooms by k, keeping the place under pixel (x, y) where it is. */
export function zoomed(f: Frame, k: number, x = f.w / 2 - (f.rotation ? 0 : .5), y = f.h / 2 - (f.rotation ? 0 : .5)): string {
  const m = mapping(f), [gx, gy] = m.toGround(x, y);
  return boundsAt(f, gx - (gx - m.cx) / k, gy - (gy - m.cy) / k, m.cs / k);
}
/** Bounds that show all these places with a margin. A single place gets a regional view. */
export function fitted(f: Frame, places: XY[], margin = .12): string | null {
  const c = converter(f.projection, f.origin), t = f.rotation * Math.PI / 180, cos = Math.cos(t), sin = Math.sin(t);
  const g = places.map(p => c.forward([...p]) as XY).filter(p => p.every(Number.isFinite)).map(([X, Y]): XY => [X * cos + Y * sin, -X * sin + Y * cos]);
  if (!g.length) return null;
  const xs = g.map(p => p[0]), ys = g.map(p => p[1]), min = (a: number[]) => a.reduce((x, y) => Math.min(x, y)), max = (a: number[]) => a.reduce((x, y) => Math.max(x, y));
  const u = (min(xs) + max(xs)) / 2, v = (min(ys) + max(ys)) / 2, least = degrees(f.projection) ? 8 : 9e5;
  const cs = Math.max(Math.max(max(xs) - min(xs), least) / (f.w * (1 - 2 * margin)), Math.max(max(ys) - min(ys), least / 2) / (f.h * (1 - 2 * margin)));
  return boundsAt(f, u * cos - v * sin, u * sin + v * cos, cs);
}
/** A sensible number of decimals for a place picked at this zoom: about a tenth of a pixel. */
export function decimals(f: Frame): number {
  const cs = mapping(f).cs, deg = degrees(f.projection) ? cs : cs / 111320;
  return Math.min(6, Math.max(1, Math.ceil(-Math.log10(deg)) + 1));
}

export const projectionName = (key: string) => config.projections.find(p => p.key === key)?.name ?? key;
export const places = (d: Doc): XY[] => d.points.flatMap(l => goodRows(l.data).map((r): XY => [r.lon!, r.lat!]));
/** Every corner of the drawings, for zooming to the data. */
export const corners = (d: Doc): XY[] => d.wkt.flatMap(l => [...l.data.matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)].map((m): XY => [+m[1], +m[2]])).filter(([x, y]) => Math.abs(x) <= 180 && Math.abs(y) <= 90);
/** The tightest regional projection that holds every record, or Robinson for worldwide data. */
export function suggested(points: XY[]): string | null {
  if (points.length < 2) return null;
  const regional = config.projections.filter(p => p.key in ORIGINS && p.extent && points.every(([x, y]) => x >= p.extent![0] && x <= p.extent![2] && y >= p.extent![1] && y <= p.extent![3]));
  const area = (e: number[]) => (e[2] - e[0]) * (e[3] - e[1]);
  return regional.sort((a, b) => area(a.extent!) - area(b.extent!))[0]?.key ?? 'epsg:54030';
}

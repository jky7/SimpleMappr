import type { Kind } from './types';

/* Ten colours for each kind of layer, as many as a map can hold. Points are strong, shaded regions soft enough to read
   points and borders on, drawings in between, because a drawing can also be a thin line. */
export const COLORS: Record<Kind, string[]> = {
  points: ['0 0 0', '214 40 40', '36 98 178', '255 190 11', '18 128 92', '240 110 30', '120 58 150', '150 75 40', '0 160 200', '235 95 160'],
  regions: ['253 180 98', '141 211 199', '195 180 225', '179 222 105', '240 120 125', '110 160 225', '252 205 229', '255 240 130', '185 120 190', '205 175 140'],
  wkt: ['66 133 214', '225 105 30', '40 155 105', '200 60 130', '125 85 200', '175 150 20', '20 165 185', '195 45 60', '135 90 60', '95 105 120'],
};
const GREYS = ['120 120 120', '150 150 150', '200 200 200', '255 255 255'];
/** What the colour picker offers: the colours new layers get, then some of the other strength and greys. */
export const swatches = (kind: Kind) => [...COLORS[kind], ...(kind === 'points' ? ['253 180 98', '141 211 199', '195 180 225', '179 222 105'] : ['0 0 0', '214 40 40', '36 98 178', '18 128 92']), ...GREYS];

const parts = (c: string) => /^\s*\d+\s+\d+\s+\d+\s*$/.test(c) ? c.trim().split(/\s+/).map(Number) : null;
/** The first colour of this kind that is not in the list yet, nor so close to one that they would be mixed up. */
export function nextColor(kind: Kind, taken: { color: string }[]): string {
  const used = taken.flatMap(l => { const p = parts(l.color); return p ? [p] : []; });
  const room = (c: string) => Math.min(Infinity, ...used.map(u => Math.hypot(...parts(c)!.map((v, i) => v - u[i]))));
  return COLORS[kind].find(c => room(c) > 60) ?? COLORS[kind].reduce((a, b) => room(b) > room(a) ? b : a);
}

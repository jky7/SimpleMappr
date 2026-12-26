import { t } from './i18n';
/* Small pictures of the server's markers for buttons and lists. Vertices are those of src/Constants/AcceptedMarkers.php;
   a null lifts the pen. These never appear on the map itself. */
const V: Record<string, (number[] | null)[]> = {
  plus: [[.5, 0], [.5, 1], null, [0, .5], [1, .5]],
  cross: [[0, 0], [1, 1], null, [0, 1], [1, 0]],
  asterisk: [[0, 0], [1, 1], null, [0, 1], [1, 0], null, [.5, 0], [.5, 1], null, [0, .5], [1, .5]],
  star: [[0, .375], [.35, .365], [.5, 0], [.65, .375], [1, .375], [.75, .625], [.875, 1], [.5, .75], [.125, 1], [.25, .625]],
  square: [[0, 1], [0, 0], [1, 0], [1, 1]],
  triangle: [[0, 1], [.5, 0], [1, 1]],
  inversetriangle: [[0, 0], [1, 0], [.5, 1]],
  hexagon: [[.23, 0], [0, .5], [.23, 1], [.77, 1], [1, .5], [.77, 0]],
};
export const shapes = (): { key: string; name: string }[] => [
  { key: 'circle', name: t('Circle') }, { key: 'square', name: t('Square') }, { key: 'triangle', name: t('Triangle') }, { key: 'star', name: t('Star') }, { key: 'hexagon', name: t('Hexagon') }, { key: 'inversetriangle', name: t('Inverse triangle') },
  { key: 'opencircle', name: t('Open circle') }, { key: 'opensquare', name: t('Open square') }, { key: 'opentriangle', name: t('Open triangle') }, { key: 'openstar', name: t('Open star') }, { key: 'openhexagon', name: t('Open hexagon') }, { key: 'inverseopentriangle', name: t('Open inverse triangle') },
  { key: 'plus', name: t('Plus') }, { key: 'cross', name: t('Cross') }, { key: 'asterisk', name: t('Asterisk') },
];
/** Symbols in an order that stays apart in print and for colour-blind readers. */
export const DISTINCT = ['circle', 'square', 'triangle', 'star', 'hexagon', 'inversetriangle', 'opencircle', 'opensquare', 'opentriangle', 'cross'];
export const rgb = (c: string) => /^\s*\d+\s+\d+\s+\d+\s*$/.test(c) ? `rgb(${c.trim().split(/\s+/).join(',')})` : 'transparent';
export const toHex = (c: string) => '#' + (c.trim() || '0 0 0').split(/\s+/).map(v => (+v || 0).toString(16).padStart(2, '0')).join('');
export const fromHex = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)).join(' ');

export function Marker({ shape, size = 12, color = '0 0 0', box }: { shape: string; size?: number; color?: string; box?: number }) {
  const line = ['plus', 'cross', 'asterisk'].includes(shape), open = shape.includes('open'), k = shape === 'inverseopentriangle' ? 'inversetriangle' : shape.replace(/^open/, '');
  const b = box ?? size + 4, o = (b - size) / 2, col = color === 'current' ? 'currentColor' : rgb(color), filled = !line && !open;
  const p = { fill: filled ? col : 'none', stroke: filled ? (color === 'current' ? 'none' : 'rgb(85,85,85)') : col, strokeWidth: filled ? 1 : 1.5, strokeLinejoin: 'round' as const };
  let d = '', pen = false;
  if (k !== 'circle') for (const v of V[k] ?? V.square) { if (!v) { pen = false; continue; } d += `${pen ? 'L' : 'M'}${(o + v[0] * size).toFixed(2)} ${(o + v[1] * size).toFixed(2)}`; pen = true; }
  return <svg className="marker" width={b} height={b} viewBox={`0 0 ${b} ${b}`} aria-hidden="true">{k === 'circle' ? <circle cx={b / 2} cy={b / 2} r={size / 2} {...p} /> : <path d={d + (line ? '' : 'Z')} {...p} />}</svg>;
}

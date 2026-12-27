import type { Group } from './coords';
import type { Kind } from './types';
import { nextColor } from './colors';

export function wheelSteps(event: WheelEvent) {
  // Read the mode first: Firefox chooses compatibility pixels if deltaY is read first.
  const mode = event.deltaMode, delta = event.deltaY;
  if (mode === 1) return Math.sign(delta);
  if (mode === 2) return Math.sign(delta) * 3;
  if (event.ctrlKey) return delta / 34;
  return Math.abs(delta) < 100 ? delta / 100 : Math.round(delta / 100);
}
export const wheelScale = (steps: number) => Math.pow(1.4, -Math.max(-6, Math.min(6, steps)));

export function joinGroups<T extends Group & { color: string }>(old: T[], add: Group[], make: (p: Group & { color: string }) => T, kind: Kind): T[] {
  const out = [...old];
  for (const g of add) {
    const i = out.findIndex(l => l.title === g.title);
    if (i < 0) out.push(make({ title: g.title, data: g.data, color: nextColor(kind, out) }));
    else out[i] = { ...out[i], data: out[i].data.trim() ? out[i].data.trimEnd() + '\n' + g.data : g.data };
  }
  return out;
}

export function decodeText(b: Uint8Array, encoding = 'auto') {
  if (encoding !== 'auto') return new TextDecoder(encoding, { fatal: true }).decode(b);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); }
  catch { return new TextDecoder('windows-1252').decode(b); }
}

export const structured = (s: string) => /^[\[{<]/.test(s) || /^(?:POINT|LINESTRING|POLYGON|MULTI\w+|GEOMETRYCOLLECTION)\s*(?:\(|EMPTY)/i.test(s);
export const windowSize = (room: { w: number; h: number }) => ({ width: Math.min(5000, Math.ceil(room.w)), height: Math.min(4000, Math.ceil(room.h)) });

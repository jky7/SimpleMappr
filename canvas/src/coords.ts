import type { Row } from './types';

/* A port of Utility::makeCoordinates, dmsToDeg and onEarth, so that the table flags exactly the lines the
   server will leave off the map. Tests/fixtures/coordinates.json holds both to the same answers. */
const JUNK = /[^\d\s,;.\-NSEWO°ºdms′‘‛'"″“‟]/giu, DASH = /[\u2010-\u2013\u2212\uFE63\uFF0D]/g, HEMISPHERE = /(?<=(?:^|[,;])[^\p{L},;]*\d(?:[^\p{L},;]|º)*)[nsew](?=\s*(?:[,;]|$))/gu;
// The server filters bytes, not characters, so other quotation marks still separate degrees from minutes.
const KEPT = new Set([0xc2, 0xb0, 0xba, 0xe2, 0x80, 0xb2, 0x98, 0x9b, 0xb3, 0x9c, 0x9f]), bytes = new TextEncoder();
const drop = (c: string) => c > '\x7f' && bytes.encode(c).some(b => KEPT.has(b)) ? c : '';
function dms(s: string): number | null {
  const parts = s.match(/\d+(?:\.\d+)?/g) ?? [];
  if (parts.length < 1 || parts.length > 3) return null;
  const [d, m = 0, sec = 0] = parts.map(Number);
  if (m >= 60 || sec >= 60) return null;
  return (d + m / 60 + sec / 3600) * (/[SWO]\s*$|^\s*-/.test(s) ? -1 : 1);
}
const numeric = (s: string) => /^-?(?:\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : null;
export function readPair(raw: string): [number | null, number | null] | null {
  const s = raw.replace(DASH, '-').replace(HEMISPHERE, c => c.toUpperCase()).replace(/[\p{Z}\s]/gu, ' ').replace(JUNK, drop).replace(/-\s+(?=\d)/g, '-');
  if (/[NSEWO]/.test(s)) {
    const c = s.split(/[,;]/);
    if (c.length !== 2 || !c[1].trim()) return null;
    if (/[EWO]/.test(c[0])) c.reverse();
    return [dms(c[0].trim()), dms(c[1].trim())];
  }
  const c = s.replace(/[^0-9\-\s,;.]/g, '').trim().split(/[\s,;]+/);
  return c.length === 2 && c[1] !== '' ? [numeric(c[0]), numeric(c[1])] : null;
}
export function readRow(raw: string, line = 0): Row {
  const p = readPair(raw), row: Row = { line, raw };
  if (!p) return { ...row, error: 'pair' };
  if (p[0] === null || p[1] === null) return { ...row, error: 'number' };
  return { ...row, lat: p[0], lon: p[1], ...(Math.abs(p[0]) > 90 || Math.abs(p[1]) > 180 ? { error: 'range' as const } : {}) };
}
const cache = new Map<string, Row[]>();
/** Every non-empty line, numbered as in the text. */
export function readRows(data: string): Row[] {
  let rows = cache.get(data);
  if (!rows) {
    rows = data.split(/\r?\n/).flatMap((raw, i) => raw.trim() ? [readRow(raw, i)] : []);
    if (cache.size > 60) cache.clear();
    cache.set(data, rows);
  }
  return rows;
}
export const goodRows = (data: string) => readRows(data).filter(r => !r.error);
const tidy = (n: number) => String(+n.toFixed(6));
/** Rewrites a line the server cannot read: a missing comma, a swapped pair, or a lost decimal point. */
export function suggestFix(r: Row): string | null {
  if (!r.error) return null;
  if (r.error !== 'range') {
    const plain = r.raw.trim().replace(/[,;]\s*$/, '').replace(/([\d°º'"′″’”]\s*)([nsNS])\s+(?=\d)/, (_, a, b) => `${a}${b.toUpperCase()}, `);
    const again = readRow(plain); return plain !== r.raw && !again.error ? `${tidy(again.lat!)}, ${tidy(again.lon!)}` : null;
  }
  if (Math.abs(r.lat!) <= 180 && Math.abs(r.lon!) <= 90) return `${tidy(r.lon!)}, ${tidy(r.lat!)}`;
  const shift = (v: number, max: number) => { while (Math.abs(v) > max) v /= 10; return tidy(v); };
  return `${shift(r.lat!, 90)}, ${shift(r.lon!, 180)}`;
}

/* ---- Tables pasted from a spreadsheet, or CSV files ---- */
export function cells(text: string): string[][] {
  text = text.replace(/\r\n?/g, '\n'); // Older Mac programs end a line with CR alone.
  const first = text.split('\n', 1)[0], count = (c: string) => first.split(c).length;
  const sep = count('\t') > 1 ? '\t' : count(';') > count(',') ? ';' : ',';
  const out: string[][] = [[]]; let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += c; i++; } else quoted = false; }
    else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { out.at(-1)!.push(cell.trim()); cell = ''; }
    else if (c === '\n') { out.at(-1)!.push(cell.trim()); cell = ''; out.push([]); }
    else cell += c;
  }
  out.at(-1)!.push(cell.trim());
  return out.filter(r => r.some(Boolean));
}
export type Group = { title: string; data: string };
const LAT = /^(?:decimal[ _]?)?lat(?:itude)?(?:[ _]?(?:dd|deg|decimal))?$/i, LON = /^(?:decimal[ _]?)?(?:lon|lng|long|longitude)(?:[ _]?(?:dd|deg|decimal))?$/i;
const NAMES = [/^scientific[ _]?name$/i, /^species$/i, /^taxon(?:[ _]?name)?$/i, /^(?:accepted[ _]?)?(?:name|taxon)$/i, /^(?:title|label|legend|group|layer)$/i];
/**
 * Coordinate tables in the layouts people really have: named columns in any order (GBIF and Darwin Core exports
 * included), title,latitude,longitude rows, bare pairs, or one column of pairs per species. Null when it is none of these.
 */
export function readTable(text: string, untitled: string): Group[] | null {
  const t = cells(text.trim()); if (!t.length) return null;
  const groups = new Map<string, string[]>(), add = (k: string, v: string) => { const g = groups.get(k || untitled); g ? g.push(v) : groups.set(k || untitled, [v]); };
  const head = t[0], pair = (s: string) => { const r = readRow(s); return !r.error || r.error === 'range'; };
  const lat = head.findIndex(c => LAT.test(c)), lon = head.findIndex(c => LON.test(c));
  if (lat >= 0 && lon >= 0) {
    const name = NAMES.map(n => head.findIndex(c => n.test(c))).find(i => i >= 0) ?? head.findIndex((c, i) => i !== lat && i !== lon && i < Math.min(lat, lon) && !!c);
    t.slice(1).forEach(r => { if (r[lat] || r[lon]) add(name >= 0 ? r[name] ?? '' : '', `${r[lat] ?? ''}, ${r[lon] ?? ''}`); });
  } else if (text.includes('\t') && head.length > 0 && !head.some(pair) && t.slice(1).some(r => r.some(pair))) {
    t.slice(1).forEach(r => r.forEach((c, i) => { if (c) add(head[i] ?? '', c); }));
  } else {
    const title = head.length === 1 && t.length > 1 && readRow(head[0]).error === 'pair' ? head[0] : ''; // A name above its coordinates.
    for (const r of t) {
      const joined = r.filter(Boolean).join(', ');
      if (r.length <= 2 && readRow(r.join(', ')).error !== 'pair') { if (joined) add(title, r.length === 1 ? r[0] : r.join(', ')); }
      else if (r.length >= 3 && readRow(`${r[1]}, ${r[2]}`).error !== 'pair') { if (r !== head || readRow(`${r[1]}, ${r[2]}`).error !== 'number') add(r[0], `${r[1]}, ${r[2]}`); }
      else if (r === head) continue;
      else return null;
    }
  }
  return groups.size && [...groups.values()].some(g => g.some(pair)) ? [...groups].map(([title, rows]) => ({ title, data: rows.join('\n') })) : null;
}

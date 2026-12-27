import { toast } from 'sonner';
import { act, useStore, zoomToData } from './store';
import { config } from './config';
import { frameOf, mapping, settled, decimals, type XY } from './geo';
import { importFile, queryRegion, type Region } from './api';
import { goodRows, readTable, type Group } from './coords';
import { newArea, newPoints } from './document';
import { accepts, placeKey, readPlaces, samePlace, togglePlace, writePlaces, type Place } from './regions';
import { DISTINCT } from './markers';
import { COLORS, nextColor } from './colors';
import { fingerprint, readMap } from './persist';
import { isZip, readWorkbook } from './xlsx';
import { n, t } from './i18n';
import type { Kind } from './types';

const full = () => { toast.error(t('That is the limit of {n} layers of one kind', { n: config.maxLayers }), { description: t('Remove a layer or combine two of them first.') }); return null; };
export const nextTitle = (kind: Kind) => { const at = { n: act().doc[kind].length + 1 }; return kind === 'points' ? t('Layer {n}', at) : kind === 'regions' ? t('Region {n}', at) : t('Drawing {n}', at); };
export const addLayer = (kind: Kind, p = {}) => act().add(kind, { title: nextTitle(kind), ...p }) ?? full();
const append = (data: string, more: string) => data.trim() ? `${data.trimEnd()}\n${more}` : more;

/** Adds a clicked place to the chosen point layer, with no more decimals than the zoom level can justify. */
export function addPoint(x: number, y: number): XY | null {
  const s = act(), f = frameOf(s.doc), p = settled(s.doc) ? mapping(f).toPlace(x, y) : null;
  if (!p) { toast(t('That spot is outside the map')); return null; }
  const k = decimals(f), line = `${p[1].toFixed(k)}, ${p[0].toFixed(k)}`;
  const layer = s.doc.points.find(l => l.id === s.sel?.id) ?? s.doc.points.at(-1);
  if (layer) { act().patch('points', layer.id, { data: append(layer.data, line) }, ''); act().set({ sel: { kind: 'points', id: layer.id } }); }
  else if (!addLayer('points', { data: line })) return null;
  return p;
}
export function setLine(id: string, line: number, raw: string | null) {
  const l = act().doc.points.find(x => x.id === id); if (!l) return;
  const a = l.data.split(/\r?\n/); if (raw === null) a.splice(line, 1); else a[line] = raw;
  act().patch('points', id, { data: a.join('\n') }, '');
}

/** Shades a place, or clears it if the layer already has it. A place moves out of any other layer it was in. */
export function shade(place: Place, only?: string) {
  const s = act(), regions = s.doc.regions, chosen = regions.find(l => l.id === (only ?? (s.sel?.kind === 'regions' ? s.sel.id : '')));
  const target = chosen && accepts(chosen.data, place) ? chosen : [...regions].reverse().find(l => accepts(l.data, place));
  if (!target) { addLayer('regions', { data: writePlaces([place]) }); return; }
  act().edit(d => ({ regions: d.regions.map(l => l.id === target.id ? { ...l, data: togglePlace(l.data, place) } : readPlaces(l.data).some(p => samePlace(p, place)) ? { ...l, data: togglePlace(l.data, place) } : l) }));
  act().set({ sel: { kind: 'regions', id: target.id } });
}
export type RegionLevel = 'countries' | 'stateprovinces_polygon';
/** Asks the server which place is under a pixel. The question is centred on the click, so it works beyond the figure too. */
export async function shadeAt(x: number, y: number, level: RegionLevel) {
  const d = act().doc; if (!settled(d)) return;
  const m = mapping(frameOf(d)), [gx, gy] = m.toGround(x, y), r = m.cs * 50;
  const form = new URLSearchParams({ width: '101', height: '101', projection: d.projection, projection_map: d.projection, origin: d.origin, origin_map: d.origin, rotation: String(d.rotation), bbox: [gx - r, gy - r, gx + r, gy + r].map(v => v.toFixed(10)).join(','), bbox_query: '50,50,50,50', qlayer: level });
  try {
    const found = readPlaces((await queryRegion(form)).join('\n'));
    if (!found.length) { toast(level === 'countries' ? t('No country there') : t('No state or province there')); return; }
    shade(found[0]);
  } catch (e) { toast.error((e as Error).message); }
}
export const regionPlace = (r: Region): Place => ({ iso: r.iso, code: r.code });
let names: Map<string, string> | null = null;
export const learnRegions = (list: Region[]) => { names ??= new Map(list.map(r => [`${r.iso}[${r.code}]`, `${r.state}, ${r.country}`])); };
export const placeName = (p: Place) => names?.get(placeKey(p)) ?? placeKey(p);

export function finishDrawing(shape: 'POLYGON' | 'LINESTRING', corners: XY[]) {
  const f = frameOf(act().doc), k = decimals(f), c = corners.map(p => `${p[0].toFixed(k)} ${p[1].toFixed(k)}`);
  if (c.length < (shape === 'POLYGON' ? 3 : 2)) { toast(shape === 'POLYGON' ? t('An area needs at least three corners') : t('A line needs at least two points')); return false; }
  const wkt = shape === 'POLYGON' ? `POLYGON((${[...c, c[0]].join(',')}))` : `LINESTRING(${c.join(',')})`, s = act(), l = s.sel?.kind === 'wkt' ? s.doc.wkt.find(x => x.id === s.sel!.id) : undefined;
  if (l) act().patch('wkt', l.id, { data: append(l.data, wkt) }, ''); else return addLayer('wkt', { data: wkt }) !== null;
  return true;
}

/* ---- Bringing data in ---- */
export const ACCEPT = '.xlsx,.csv,.tsv,.txt,.wkt,.json,.geojson,.kml,.xml,.rss';
function merge(points: Group[], wkt: Group[], dropped: number) {
  const d = act().doc, join = <T extends Group & { color: string }>(old: T[], add: Group[], make: (p: Group & { color: string }) => T, kind: Kind): T[] => {
    const out = [...old]; for (const g of add) { const i = out.findIndex(l => l.title === g.title); if (i >= 0) out[i] = { ...out[i], data: append(out[i].data, g.data) }; else out.push(make({ title: g.title, data: g.data, color: nextColor(kind, out) })); } return out;
  };
  const P = join(d.points, points, newPoints, 'points'), W = join(d.wkt, wkt, newArea, 'wkt');
  if (P.length > config.maxLayers || W.length > config.maxLayers) { toast.error(t('This would make {n} layers', { n: Math.max(P.length, W.length) }), { description: t('A map holds up to {n} layers of one kind. Combine some groups in your file and try again.', { n: config.maxLayers }) }); return; }
  const before = d, first = !d.points.length && !d.wkt.length;
  act().edit(() => ({ points: P, wkt: W }));
  const good = points.reduce((a, g) => a + goodRows(g.data).length, 0), all = points.reduce((a, g) => a + g.data.split('\n').filter(x => x.trim()).length, 0), shapes = wkt.reduce((a, g) => a + g.data.split('\n').length, 0), bad = all - good + dropped;
  const what = [all && n(good, '{n} record', '{n} records'), shapes && n(shapes, '{n} drawing', '{n} drawings')].filter(Boolean).join(', ');
  toast.success(t('Added {what}', { what }), {
    description: bad ? n(bad, '{n} line could not be placed on the map.', '{n} lines could not be placed on the map.') : undefined,
    action: first ? { label: t('Zoom to it'), onClick: () => zoomToData() } : { label: t('Replace instead'), onClick: () => { act().set({ doc: { ...act().doc, points: join([], points, newPoints, 'points'), wkt: join([], wkt, newArea, 'wkt') }, past: [...act().past.slice(0, -1), before] }); } },
  });
}
export async function importText(text: string, name = 'pasted.txt') {
  const s = text.replace(/^\ufeff/, '').trim(); if (!s) return;
  const structured = /^[\[{<]/.test(s) || /^(?:POINT|LINESTRING|POLYGON|MULTI\w+|GEOMETRYCOLLECTION)\s*(?:\(|EMPTY)/i.test(s);
  const table = structured ? null : readTable(s, t('Imported data'));
  if (table) { merge(table, [], 0); return; }
  try {
    const r = await importFile(new Blob([s], { type: 'text/plain' }), name);
    if (r.document) { act().load(readMap(r.document)); toast.success(t('Map settings opened'), { action: { label: t('Undo'), onClick: () => act().undo() } }); }
    else merge(r.coords, r.wkt, r.bad_drawings.length);
  } catch (e) { toast.error(t('Nothing was imported'), { description: (e as Error).message }); }
}
/** Reads Excel workbooks, and the text encodings spreadsheets really save: UTF-8, UTF-16 with its mark, and Windows-1252. */
export async function importAny(file: File) {
  if (file.size > 5 * 1024 * 1024) { toast.error(t('That file is larger than 5 MiB')); return; }
  const b = new Uint8Array(await file.arrayBuffer()); let s: string;
  if (isZip(b)) {
    const sheet = await readWorkbook(b).catch(() => null);
    if (sheet === null) toast.error(t('That file could not be read'), { description: t('Spreadsheets have to be .xlsx or .csv, without a password. Open yours in Excel or Google Sheets, save it as one of those and try again.') });
    else if (!sheet) toast.error(t('Nothing was imported'), { description: t('The spreadsheet is empty.') });
    else await importText(sheet, 'spreadsheet.csv');
    return;
  }
  if (b[0] === 0xff && b[1] === 0xfe) s = new TextDecoder('utf-16le').decode(b);
  else if (b[0] === 0xfe && b[1] === 0xff) s = new TextDecoder('utf-16be').decode(b);
  else try { s = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { s = new TextDecoder('windows-1252').decode(b); }
  if (s.includes('\0')) { toast.error(t('That file could not be read'), { description: t('Spreadsheets have to be .xlsx or .csv, without a password. Open yours in Excel or Google Sheets, save it as one of those and try again.') }); return; }
  await importText(s, /\.\w+$/.test(file.name) ? file.name : 'import.txt');
}

export const alike = (points: { shape: string }[]) => new Set(points.map(l => l.shape)).size < points.length;
/** Another marker for every layer, for black and white print. The colours stay, unless two layers share one. */
export const giveSymbols = () => act().edit(d => {
  const own = new Set(d.points.map(l => l.color)).size === d.points.length;
  return { points: d.points.map((l, i) => ({ ...l, shape: DISTINCT[i % DISTINCT.length], ...(own ? {} : { color: COLORS.points[i % COLORS.points.length] }) })) };
});
export const isSaved = () => { const s = act(); return !!s.saved && s.savedText === fingerprint(s.doc); };
export const useSaved = () => useStore(s => !!s.saved && s.savedText === fingerprint(s.doc));
export const problems = (data: string) => data.trim() ? goodRows(data).length : 0;

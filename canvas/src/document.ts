import { config } from './config';
import type { AreaLayer, Doc, Embed, PointLayer } from './types';

let serial = 0;
export const uid = () => `l${++serial}`;

/** The longitudes the classic editor fills in for the projections that take one. */
export const ORIGINS: Record<string, string> = { 'esri:102009': '-96', 'esri:102015': '-60', 'esri:102014': '10', 'esri:102012': '105', 'esri:102024': '25', 'epsg:3112': '134' };
export const WORLD = '-180,-90,180,90';
export const BACKGROUNDS = ['relief', 'reliefalt', 'reliefgrey', 'reliefgreyalt'];

/** The classic editor's starting map. Both editors must open on the same picture. */
export const blankDoc = (): Doc => ({
  title: '', points: [], regions: [], wkt: [], on: { countries: true },
  gridspace: '', hideGridLabels: false, thickness: 1.25,
  projection: 'epsg:4326', origin: '', width: 900, height: 450, rotation: 0,
  bbox: WORLD, bboxProjection: 'epsg:4326', bboxOrigin: '', crop: '',
  embed: { border: false, legend: false, scalebar: false, scalelinethickness: false }, factor: 3, filetype: 'svg',
});
/** New layers start exactly as they do in the classic editor. */
export const newPoints = (p: Partial<PointLayer> = {}): PointLayer => ({ title: '', data: '', shape: 'circle', size: 10, color: '0 0 0', shadow: false, ...p, id: uid() });
export const newArea = (p: Partial<AreaLayer> = {}): AreaLayer => ({ title: '', data: '', color: '150 150 150', border: true, hatch: false, ...p, id: uid() });

const text = (v: unknown) => v === null || v === undefined || v === false ? '' : String(v);
const enabled = (v: unknown) => v === true || v === 1 || (typeof v === 'string' && ['1', 'on', 'true', 'yes'].includes(v.trim().toLowerCase()));
const number = (v: unknown, fallback: number) => { const n = Number(v); return text(v) !== '' && Number.isFinite(n) && n > 0 ? n : fallback; };

/**
 * The layers that are on, in the order of the classic editor's checkboxes. The server draws them in the order it
 * receives them, so another order puts other lines and labels on top. Layers this server does not have are left out.
 */
const switchedOn = (on: Doc['on']) => [...Object.keys(config.layers), ...Object.keys(config.labels), 'grid'].filter(k => on[k]);

/** Reads a schema version 1 document the way the classic editor loads one. */
export function fromMap(m: any): Doc {
  const d = blankDoc(), used = (r: any) => text(r.title).trim() !== '' || text(r.data).trim() !== '';
  const area = (r: any): AreaLayer => ({ id: uid(), title: text(r.title), data: text(r.data), color: text(r.color), border: enabled(r.border), hatch: enabled(r.hatch) });
  d.title = text(m.save?.title);
  d.points = (m.coords ?? []).filter(used).map((r: any): PointLayer => ({ id: uid(), title: text(r.title), data: text(r.data), shape: text(r.shape) || 'circle', size: number(r.size, 10), color: text(r.color) || '0 0 0', shadow: enabled(r.shadow) }));
  d.regions = (m.regions ?? []).filter(used).map(area);
  d.wkt = (m.wkt ?? []).filter(used).map(area);
  d.on = Object.fromEntries(Object.entries(m.layers ?? {}).filter(([, v]) => enabled(v)).map(([k]) => [k, true]));
  d.gridspace = text(m.gridspace !== undefined ? m.gridspace : m.grid_space);
  d.hideGridLabels = enabled(m.hide_gridlabel);
  d.thickness = number(m.border_thickness, 1.25);
  d.projection = text(m.projection) || 'epsg:4326';
  d.origin = d.projection in ORIGINS ? text(m.origin) || ORIGINS[d.projection] : '';
  d.width = number(m.width, 900); d.height = number(m.height, d.width / 2);
  d.rotation = ((Math.trunc(Number(m.rotation) || 0) % 360) + 360) % 360;
  d.bbox = text(m.bbox_map) || WORLD; d.bboxProjection = text(m.projection_map) || 'epsg:4326'; d.bboxOrigin = text(m.origin_map);
  d.crop = text(m.bbox_rubberband);
  for (const k of Object.keys(d.embed) as (keyof Embed)[]) d.embed[k] = enabled(m.options?.[k]);
  d.factor = number(m.download_factor, 3); d.filetype = text(m.download_filetype) || 'svg';
  return d;
}

/** The same document the classic editor would save, so either editor can open what the other wrote. */
export function toMap(d: Doc) {
  const on = (k: string, v: boolean) => v ? { [k]: 'on' } : {};
  const area = (l: AreaLayer) => ({ title: l.title, data: l.data, color: l.color, ...on('border', l.border), ...on('hatch', l.hatch) });
  // The classic editor always has at least three rows of each kind and takes the colours of the empty ones from here.
  const three = <T,>(rows: T[], blank: () => T): T[] => [...rows, ...Array.from({ length: Math.max(0, 3 - rows.length) }, blank)];
  return {
    schema_version: 1, projection: d.projection, projection_map: d.bboxProjection, bbox_map: d.bbox, bbox_rubberband: d.crop,
    rotation: d.rotation, origin: d.origin, origin_map: d.bboxOrigin, border_thickness: d.thickness, gridspace: d.gridspace,
    ...on('hide_gridlabel', d.hideGridLabels), download_factor: d.factor, download_filetype: d.filetype, width: d.width, height: d.height, output: 'png',
    save: { title: d.title.trim() },
    coords: three(d.points, newPoints).map(l => ({ title: l.title, data: l.data, color: l.color, ...on('shadow', l.shadow), shape: l.shape, size: l.size })),
    wkt: three(d.wkt, newArea).map(area), regions: three(d.regions, newArea).map(area),
    layers: Object.fromEntries(switchedOn(d.on).map(k => [k, 'on'])),
    options: Object.fromEntries(Object.entries(d.embed).map(([k, v]) => [k, v ? 1 : ''])),
  };
}

/**
 * The fields the classic editor posts for this map, under the same names. Both editors draw through the same
 * server renderer, so sending the same fields is what makes the two maps identical, pixel for pixel.
 */
export function mapForm(d: Doc): URLSearchParams {
  const f = new URLSearchParams(), lines = (s: string) => s.replace(/\r?\n/g, '\r\n');
  d.points.forEach((l, i) => {
    f.set(`coords[${i}][title]`, l.title); f.set(`coords[${i}][data]`, lines(l.data)); f.set(`coords[${i}][shape]`, l.shape);
    f.set(`coords[${i}][size]`, String(l.size)); f.set(`coords[${i}][color]`, l.color); if (l.shadow) f.set(`coords[${i}][shadow]`, 'on');
  });
  for (const kind of ['regions', 'wkt'] as const) d[kind].forEach((l, i) => {
    f.set(`${kind}[${i}][title]`, l.title); f.set(`${kind}[${i}][data]`, lines(l.data)); f.set(`${kind}[${i}][color]`, l.color);
    if (l.border) f.set(`${kind}[${i}][border]`, 'on'); if (l.hatch) f.set(`${kind}[${i}][hatch]`, 'on');
  });
  // The server draws any layer whose key is present, so a layer that is off must be left out.
  for (const k of switchedOn(d.on)) f.set(`layers[${k}]`, 'on');
  f.set('gridspace', d.gridspace); if (d.hideGridLabels) f.set('hide_gridlabel', 'on');
  f.set('projection', d.projection); f.set('projection_map', d.bboxProjection);
  f.set('origin', d.origin); f.set('origin_map', d.bboxOrigin); f.set('bbox_map', d.bbox);
  f.set('rotation', String(d.rotation)); f.set('width', String(d.width)); f.set('height', String(d.height));
  f.set('border_thickness', String(d.thickness));
  return f;
}
const RELIEF_PREVIEW_LAYERS = ['relief', 'reliefalt', 'reliefgrey', 'reliefgreyalt'];
export function previewForm(d: Doc): URLSearchParams {
  const f = mapForm(d);
  f.set('output', RELIEF_PREVIEW_LAYERS.some(k => d.on[k]) ? 'jpg' : 'png');
  return f;
}

export type Download = { filetype: string; factor: number; name: string };
/** Between the margins of the page the server makes for Word. */
export const WORD = 159;
export const endpoint = (type: string) => ['pptx', 'docx', 'kml'].includes(type) ? `/${type}` : '/application';
/** A download request, again field for field what the classic editor sends. */
export function downloadForm(d: Doc, x: Download): URLSearchParams {
  const f = mapForm(d);
  for (const [k, v] of Object.entries(d.embed)) f.set(`options[${k}]`, v ? '1' : '');
  f.set('output', x.filetype === 'kml' ? 'png' : x.filetype); f.set('file_name', x.name); f.set('download_factor', String(x.factor));
  if (endpoint(x.filetype) === '/application') f.set('download', '1');
  if (x.filetype === 'docx') f.set('print_width', pxToMm(outputSize(d)[0]).toFixed(2));
  if (d.crop && x.filetype !== 'kml') { f.set('crop', '1'); f.set('bbox_rubberband', d.crop); }
  f.set('download_token', String(Date.now()));
  return f;
}
export const fileName = (s: string) => s.replace(/[~$?*,:;{}\[\]\\ "'\/@#!%\^()<>.+=|`&]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'map';

/* ---- Printed size. 900 px, the classic width, prints two journal columns (174 mm) wide. ---- */
export const MM = 174 / 900;
export const mmToPx = (mm: number) => Math.round(mm / MM);
export const pxToMm = (px: number) => px * MM;
export const dpi = (factor: number) => Math.round(factor * 25.4 / MM);
/** The server refuses more than 5,000 pixels a side or 20 megapixels. */
export const allowed = (w: number, h: number, f: number) => w * f <= 5000 && h * f <= 5000 && w * h * f * f <= 20e6;
export function outputSize(d: Doc): [number, number] {
  if (!d.crop) return [d.width, d.height];
  const [a, b, c, e] = d.crop.split(',').map(Number); return [Math.abs(c - a), Math.abs(e - b)];
}

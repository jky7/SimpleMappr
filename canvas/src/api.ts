import { config } from './config';
import { t } from './i18n';
import type { Group } from './coords';

export class ApiError extends Error { constructor(message: string, readonly status: number) { super(message); } }
/** Same-origin requests with the CSRF header and a deadline. The server's own error text is shown when there is one. */
export async function request(path: string, init: RequestInit & { wait?: number } = {}): Promise<Response> {
  const { wait = 30000, signal, ...rest } = init, limit = AbortSignal.timeout(wait);
  let r: Response;
  try {
    r = await fetch(config.baseUrl + path, { credentials: 'same-origin', ...rest, headers: { 'X-CSRF-Token': config.csrfToken, 'X-Requested-With': 'XMLHttpRequest', ...rest.headers }, signal: signal ? AbortSignal.any([signal, limit]) : limit });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError(limit.aborted ? t('The server took too long to answer.') : t('The server could not be reached.'), 0);
  }
  if (!r.ok) {
    const error = r.headers.get('content-type')?.includes('json') ? (await r.json().catch(() => null))?.error : null;
    throw new ApiError(typeof error === 'string' ? error : t('Something went wrong on the server.'), r.status);
  }
  return r;
}
export const json = async <T,>(path: string, init?: RequestInit & { wait?: number }): Promise<T> => {
  const r = await request(path, init);
  try { return await r.json() as T; } catch { throw new ApiError(t('The server sent an answer that could not be read.'), r.status); }
};
const post = (body: URLSearchParams | FormData): RequestInit => ({ method: 'POST', body });

import { decodePreview, previewBody, type Rendered } from './preview';
export { previewScale, type Rendered } from './preview';

/** Request a preview in one round trip (length-prefixed JSON metadata + raw image bytes), with JSON fallback. */
export async function renderMap(form: URLSearchParams, signal: AbortSignal, options?: { fastRelief?: boolean; scale?: number }): Promise<Rendered> {
  const body = previewBody(form, options?.fastRelief, options?.scale);
  const r = await request('/application.json', { ...post(body), signal });
  try { return decodePreview(await r.arrayBuffer(), (r.headers.get('content-type') || '').includes('application/vnd.simplemappr.preview')); }
  catch { throw new ApiError(t('The server sent an answer that could not be read.'), r.status); }
}
export const download = async (path: string, form: URLSearchParams, signal?: AbortSignal) => (await request(path + (config.locale === 'en_US' ? '' : `?locale=${config.locale}`), { ...post(form), signal, wait: 90000 })).blob();
export const queryRegion = (form: URLSearchParams) => json<string[]>('/query', post(form));

export type SavedMap = { mid: number; title: string; created: number; updated: number | null; sid: number | null; share: string | null };
export const listMaps = () => json<SavedMap[]>('/usermap.json');
export const openMap = (mid: number) => json<{ map: unknown; title: string; share_url: string | null }>(`/usermap/${mid}.json`);
/** `mid` is the open map, updated in place while its title is unchanged. Without `replace`, a title another map has is a 409. */
export function saveMap(map: Record<string, any>, mid?: number, replace = false) {
  const f = new URLSearchParams();
  const put = (name: string, v: any) => { if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) put(`${name}[${k}]`, x); else f.set(name, String(v)); };
  for (const [k, v] of Object.entries(map)) if (k !== 'schema_version') put(k, v);
  if (mid) f.set('save[mid]', String(mid)); if (replace) f.set('save[replace]', '1');
  return json<{ mid: number; share_url: string | null }>('/usermap', post(f));
}
export const deleteMap = (mid: number) => json('/usermap/' + mid, { method: 'DELETE' });
export const shareMap = (mid: number) => json<{ sid: number; url: string }>('/share', post(new URLSearchParams({ mid: String(mid) })));
export const unshareMap = (sid: number) => json('/share/' + sid, { method: 'DELETE' });
export type Imported = { document?: unknown; coords: Group[]; wkt: Group[]; bad_drawings: string[] };
export function importFile(file: Blob, name: string) { const f = new FormData(); f.set('file', file, name); f.set('input_format', 'auto'); f.set('encoding', 'UTF-8'); return json<Imported>('/import', post(f)); }
export const fragment = async (name: string) => (await request(`/${name}?locale=${config.locale}`)).text();

export type Region = { iso: string; country: string; state: string; code: string };
let regions: Promise<Region[]> | null = null;
export const listRegions = () => regions ??= json<{ country_iso: string; country: string; stateprovince: string; stateprovince_code: string }[]>('/places.json')
  .then(rows => rows.map(r => ({ iso: r.country_iso, country: r.country, state: r.stateprovince, code: r.stateprovince_code })), e => { regions = null; throw e; });

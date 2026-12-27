import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronRight, ClipboardPaste, Download, Ellipsis, Eraser, GripVertical, MapPin, PaintBucket, PenTool, Plus, Search, Shapes, Trash2, Upload, X } from 'lucide-react';
import { act, resetOrigin, setProjection, useDoc, useStore } from './store';
import { useView } from './render';
import { BACKGROUNDS, ORIGINS } from './document';
import { config, hasLayer } from './config';
import { places, suggested } from './geo';
import { readRows, suggestFix } from './coords';
import { ACCEPT, addLayer, alike, giveSymbols, importAny, learnRegions, placeName, problems, regionPlace, setLine, shade } from './actions';
import { listRegions, type Region } from './api';
import { isState, placeKey, readPlaces, samePlace, togglePlace, type Place } from './regions';
import { Marker, rgb } from './markers';
import { Btn, Choices, ColorPicker, FileButton, Icon, Menu, Pop, Seg, ShapePicker, Slide, Spinner, Toggle, cx, type Item } from './ui';
import { num, t } from './i18n';
import type { AreaLayer, Doc, Kind, PointLayer, Row } from './types';

/** A small CSV with the right headings, to fill in and import. */
export const TemplateLink = () => <a className="btn" data-v="ghost" data-size="s" href={`${config.base}/public/files/template.csv`} download="simplemappr-template.csv"><Download size={15} />{t('Download a template')}</a>;
export const reason = (r: Row) => r.error === 'pair' ? t('Needs a latitude and a longitude') : r.error === 'number' ? t('Not a coordinate') : Math.abs(r.lat!) > 90 ? t('Latitude {n} is beyond 90', { n: num(r.lat!) }) : t('Longitude {n} is beyond 180', { n: num(r.lon!) });

/* ---- Styles ---- */
export function PointStyle({ l }: { l: PointLayer }) {
  const set = (p: Partial<PointLayer>) => act().patch('points', l.id, p);
  return <><div className="fld"><span>{t('Marker')}</span><ShapePicker value={l.shape} onChange={shape => set({ shape })} /></div><Slide label={t('Size')} value={l.size} min={6} max={16} step={2} format={v => `${v} px`} onChange={size => set({ size })} /><div className="fld"><span>{t('Colour')}</span><ColorPicker kind="points" value={l.color} onChange={color => set({ color })} /></div><Toggle label={t('Shadow')} on={l.shadow} onChange={shadow => set({ shadow })} /></>;
}
function AreaStyle({ l, kind }: { l: AreaLayer; kind: Kind }) {
  const set = (p: Partial<AreaLayer>) => act().patch(kind, l.id, p);
  return <><div className="fld"><span>{t('Colour')}</span><ColorPicker kind={kind} value={l.color} onChange={color => set({ color })} /></div><Toggle label={t('Border')} on={l.border} onChange={border => set({ border })} /><Toggle label={t('Hatched')} on={l.hatch} onChange={hatch => set({ hatch })} /></>;
}
const isPoint = (l: PointLayer | AreaLayer): l is PointLayer => 'shape' in l;
export const Key = ({ l }: { l: PointLayer | AreaLayer }) => isPoint(l) ? <Marker shape={l.shape} size={Math.min(16, l.size)} color={l.color} box={20} /> : <i className={cx('sw', l.hatch && 'hatch')} style={{ backgroundColor: rgb(l.color), borderColor: l.border ? '#111' : 'transparent' }} />;
export const StyleButton = ({ l, kind }: { l: PointLayer | AreaLayer; kind: Kind }) => <Pop label={t('Symbol')} side="right" w={264} trigger={<button type="button" className="mk" aria-label={t('Change the symbol of {name}', { name: l.title || t('this layer') })}><Key l={l} /></button>}>{isPoint(l) ? <PointStyle l={l} /> : <AreaStyle l={l} kind={kind} />}</Pop>;

/* ---- Region search ---- */
export function useRegions(on: boolean) {
  const [list, setList] = useState<Region[]>([]), [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  useEffect(() => { if (!on || list.length || state === 'busy') return; setState('busy'); listRegions().then(r => { learnRegions(r); setList(r); setState('idle'); }, () => setState('failed')); }, [on]);
  return { list, state };
}
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export type Found = { place: Place; name: string; note: string };
export function findRegions(list: Region[], q: string, limit = 30): Found[] {
  const s = fold(q.trim()); if (s.length < 2) return [];
  const countries = [...new Set(list.map(r => r.country))].filter(c => fold(c).includes(s)).map(c => ({ place: { name: c }, name: c, note: t('Country') }));
  const states = list.filter(r => r.state && r.code && fold(r.state).includes(s)).map(r => ({ place: regionPlace(r), name: r.state, note: r.country }));
  const rank = (f: Found) => (fold(f.name).startsWith(s) ? 0 : 2) + (isState(f.place) ? 1 : 0);
  return [...countries, ...states].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, limit);
}
function RegionSearch({ l }: { l: AreaLayer }) {
  const [q, setQ] = useState(''), [at, setAt] = useState(0), { list, state } = useRegions(q.length > 0), found = useMemo(() => findRegions(list, q), [list, q]), chosen = readPlaces(l.data);
  const pick = (f?: Found) => { if (!f) return; shade(f.place, l.id); setQ(''); setAt(0); };
  return <div className="rs"><label className="find"><Search size={15} /><input value={q} placeholder={t('Add a country, state or province')} aria-label={t('Add a country, state or province')} role="combobox" aria-expanded={found.length > 0} aria-controls={`rs-${l.id}`} aria-activedescendant={found.length ? `rs-${l.id}-${at}` : undefined} onChange={e => { setQ(e.target.value); setAt(0); }} onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt(a => Math.max(0, Math.min(found.length - 1, a + (e.key === 'ArrowDown' ? 1 : -1)))); } if (e.key === 'Enter') { e.preventDefault(); pick(found[at]); } if (e.key === 'Escape' && q) { e.stopPropagation(); setQ(''); } }} />{state === 'busy' && <Spinner />}</label>
    {q.trim().length > 1 && <ul id={`rs-${l.id}`} role="listbox" aria-label={t('Places')}>{found.map((f, i) => <li key={placeKey(f.place) + f.note} id={`rs-${l.id}-${i}`} role="option" aria-selected={i === at} ref={i === at ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined} onPointerMove={() => setAt(i)} onClick={() => pick(f)}><span className="ck">{chosen.some(p => samePlace(p, f.place)) && <Check size={14} />}</span><span>{f.name}</span><small>{f.note}</small></li>)}{!found.length && state !== 'busy' && <li className="none">{state === 'failed' ? t('The list of places could not be loaded.') : t('No place called “{q}”. Try its English name.', { q })}</li>}</ul>}
    {chosen.length > 0 && <div className="chips">{chosen.map((p, i) => <button key={placeKey(p) + i} type="button" className="chip" aria-label={t('Remove {name}', { name: placeName(p) })} onClick={() => act().patch('regions', l.id, { data: togglePlace(l.data, p) }, '')}>{placeName(p)}<X size={13} /></button>)}</div>}</div>;
}

/* ---- Layers ---- */
export const FixLine = ({ l, r }: { l: PointLayer; r: Row }) => { const fix = suggestFix(r); return <p className="bad"><AlertTriangle size={14} /><span>{t('Line {n}', { n: r.line + 1 })}: <code>{r.raw.trim().slice(0, 60)}</code> {reason(r)}</span>{fix && <button type="button" className="fix" onClick={() => setLine(l.id, r.line, fix)}>{t('Use {fix}', { fix })}</button>}</p>; };
function PointBody({ l }: { l: PointLayer }) {
  const rows = readRows(l.data), bad = rows.filter(r => r.error), focus = useStore(s => s.focus?.id === l.id ? s.focus.line : -1), box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const el = box.current; if (focus < 0 || !el) return; const at = l.data.split('\n').slice(0, focus).join('\n').length + (focus ? 1 : 0), end = l.data.indexOf('\n', at); el.setSelectionRange(at, end < 0 ? l.data.length : end); el.scrollTop = Math.max(0, focus * 21 - 60); if (matchMedia('(pointer: fine)').matches) el.focus({ preventScroll: true }); }, [focus]);
  return <><textarea ref={box} className="input mono" rows={Math.min(9, Math.max(4, rows.length + 1))} spellCheck={false} wrap="off" aria-label={t('Coordinates')} value={l.data} placeholder={'45.42, -75.69\n58°31\'58"N, 100°21\'44"W'} onChange={e => act().patch('points', l.id, { data: e.target.value })} />
    {bad.slice(0, 4).map(r => <FixLine key={r.line} l={l} r={r} />)}{bad.length > 4 && <button type="button" className="more" onClick={() => act().set({ tab: 'table' })}>{t('See all {n} problems in the table', { n: bad.length })}</button>}</>;
}
function Grip({ kind, i, title }: { kind: Kind; i: number; title: string }) {
  const to = (from: number, at: number) => act().edit(d => { const a = [...d[kind]] as { id: string }[]; if (at < 0 || at >= a.length) return {}; const [x] = a.splice(from, 1); a.splice(at, 0, x); return { [kind]: a }; }, `order:${kind}`);
  const down = (e: React.PointerEvent<HTMLButtonElement>) => {
    const el = e.currentTarget, list = el.closest('ul')!; e.preventDefault(); el.setPointerCapture(e.pointerId); let at = i;
    const move = (m: PointerEvent) => { const rows = [...list.children].map(r => r.getBoundingClientRect()), next = rows.findIndex(r => m.clientY < r.top + r.height / 2), want = next < 0 ? rows.length - 1 : next > at ? next - 1 : next; if (want !== at) { to(at, want); at = want; } };
    const done = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', done); el.removeEventListener('pointercancel', done); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', done); el.addEventListener('pointercancel', done);
  };
  return <button type="button" className="grip" aria-label={t('Move {name}. Use the up and down arrow keys.', { name: title })} onPointerDown={down} onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); to(i, i + (e.key === 'ArrowUp' ? -1 : 1)); } }}><GripVertical size={14} /></button>;
}
function LayerRow({ l, kind, i }: { l: PointLayer | AreaLayer; kind: Kind; i: number }) {
  const open = useStore(s => s.sel?.id === l.id), hot = useStore(s => s.hover?.id === l.id), name = l.title || t('Untitled layer'), bad = isPoint(l) && readRows(l.data).some(r => r.error);
  const count = isPoint(l) ? problems(l.data) : kind === 'regions' ? readPlaces(l.data).length : l.data.split('\n').filter(x => x.trim()).length, toggle = () => act().set({ sel: open ? null : { kind, id: l.id }, focus: null });
  const items: Item[] = [...(isPoint(l) ? [{ label: t('Add by clicking the map'), icon: MapPin, on: () => act().set({ sel: { kind, id: l.id }, tool: 'point', sheet: false }) }] : kind === 'regions' ? [{ label: t('Pick on the map'), icon: PaintBucket, on: () => act().set({ sel: { kind, id: l.id }, tool: 'region', sheet: false }) }] : [{ label: t('Draw on the map'), icon: PenTool, on: () => act().set({ sel: { kind, id: l.id }, tool: 'draw', sheet: false }) }]), { label: t('Clear its data'), icon: Eraser, on: () => act().patch(kind, l.id, { data: '' }, ''), disabled: !l.data }, '-', { label: t('Remove layer'), icon: Trash2, danger: true, on: () => act().remove(kind, l.id) }];
  return <li className={cx('row', open && 'open', hot && 'hot')}><div className="row-h"><Grip kind={kind} i={i} title={name} /><StyleButton l={l} kind={kind} />
    <input className="name" value={l.title} maxLength={200} placeholder={t('Legend text')} aria-label={t('Legend text')} onChange={e => act().patch(kind, l.id, { title: e.target.value })} />
    {bad && <AlertTriangle size={14} className="warn-i" aria-label={t('Some lines are not on the map')} />}<small>{num(count)}</small>
    <button type="button" className="tw" aria-expanded={open} aria-label={open ? t('Close {name}', { name }) : t('Open {name}', { name })} onClick={toggle}>{open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</button><Menu align="end" trigger={<button type="button" className="tw" aria-label={t('More for {name}', { name })}><Ellipsis size={16} /></button>} items={items} /></div>
    {open && <div className="row-c">{isPoint(l) ? <PointBody l={l} /> : kind === 'regions' ? <RegionSearch l={l} /> : <textarea className="input mono" rows={5} spellCheck={false} aria-label="Well-Known Text" placeholder="POLYGON((-70 63,-70 48,-106 48,-106 63,-70 63))" value={l.data} onChange={e => act().patch('wkt', l.id, { data: e.target.value })} />}</div>}</li>;
}
function Section({ kind, title, tip, empty, add }: { kind: Kind; title: string; tip: string; empty: string; add: () => void }) {
  const list = useDoc(d => d[kind]);
  return <section className="sec"><header><h2>{title}</h2><Icon label={tip} onClick={add}><Plus size={17} /></Icon></header>{list.length ? <ul className="rows">{(list as (PointLayer | AreaLayer)[]).map((l, i) => <LayerRow key={l.id} l={l} kind={kind} i={i} />)}</ul> : <p className="empty">{empty}</p>}</section>;
}
export function DataTab() {
  const points = useDoc(d => d.points), bad = useView(v => v.badDrawings), regions = useDoc(d => d.regions.length); useRegions(regions > 0);
  return <><Section kind="points" title={t('Points')} tip={t('Add a point layer')} empty={t('Drop a file here, paste rows from a spreadsheet, or press P and click the map.')} add={() => addLayer('points')} />
    <div className="acts"><FileButton v="ghost" size="s" accept={ACCEPT} onFile={f => void importAny(f)}><Upload size={15} />{t('Import a file')}</FileButton><Btn v="ghost" size="s" onClick={() => act().set({ dialog: 'paste' })}><ClipboardPaste size={15} />{t('Paste data')}</Btn><TemplateLink />{points.length > 1 && alike(points) && <Btn v="ghost" size="s" onClick={giveSymbols}><Shapes size={15} />{t('Give each layer its own symbol')}</Btn>}</div>
    <Section kind="regions" title={t('Shaded regions')} tip={t('Add a region layer')} empty={t('Press R and click a country, state or province.')} add={() => addLayer('regions')} />
    <Section kind="wkt" title={t('Drawings')} tip={t('Add a drawing layer')} empty={t('Press D to outline an area or line on the map.')} add={() => addLayer('wkt')} />
    {bad.map((b, i) => <p key={i} className="bad"><AlertTriangle size={14} /><span>{t('This drawing could not be read')}: <code>{b.slice(0, 90)}</code></span></p>)}</>;
}

/* ---- Map style ---- */
export const LINES = () => ([['countries', t('Countries')], ['stateprovinces', t('States and provinces')], ['lakesOutline', t('Lakes, outline')], ['lakes', t('Lakes, grey')], ['rivers', t('Rivers')], ['oceans', t('Oceans, grey')], ['roads', t('Roads')], ['railroads', t('Railroads')]] as [string, string][]).filter(([k]) => hasLayer(k));
export const THEMES = () => ([['conservation', t('Biodiversity hotspots')], ['ecoregions', t('RESOLVE ecoregions')]] as [string, string][]).filter(([k]) => hasLayer(k));
export const LABELS = () => ([['countrynames', t('Countries')], ['stateprovnames', t('States and provinces')], ['placenames', t('Places')], ['lakenames', t('Lakes')], ['rivernames', t('Rivers')], ['marineLabels', t('Seas')], ['physicalLabels', t('Physical features')], ['hotspotLabels', t('Biodiversity hotspots')], ['ecoregionLabels', t('RESOLVE ecoregions')]] as [string, string][]).filter(([k]) => hasLayer(k));
export const BASES = () => ([['', t('Outline')], ['relief', t('Relief')], ['reliefalt', 'Natural Earth'], ['reliefgrey', t('Grey relief')], ['reliefgreyalt', t('Dark grey')]] as [string, string][]).filter(([k]) => !k || hasLayer(k));
/** When an older map has several backgrounds on, the server draws only the last one. */
export const baseOf = (d: Doc) => Object.keys(config.layers).filter(k => BACKGROUNDS.includes(k) && d.on[k]).at(-1) ?? '';
export const setBase = (b: string) => act().edit(d => ({ on: { ...Object.fromEntries(Object.entries(d.on).filter(([k]) => !BACKGROUNDS.includes(k))), ...(b ? { [b]: true } : {}) } }));
export const setLayer = (k: string, on: boolean) => act().edit(d => ({ on: { ...d.on, [k]: on } }));
export const thumb = (name: string) => `${config.base}/public/images/canvas/${name}.png`;
const Toggles = ({ set }: { set: [string, string][] }) => { const on = useDoc(d => d.on); return <div className="toggles">{set.map(([k, name]) => <Toggle key={k} label={name} on={!!on[k]} onChange={v => setLayer(k, v)} />)}</div>; };
const Block = ({ title, children }: { title: string; children: React.ReactNode }) => <section className="sec"><header><h2>{title}</h2></header>{children}</section>;
export function StyleTab() {
  const base = useDoc(baseOf), thickness = useDoc(d => d.thickness), rotation = useDoc(d => d.rotation), grid = useDoc(d => d.on.grid ? d.gridspace || 'auto' : 'off'), hidden = useDoc(d => d.hideGridLabels), themes = THEMES();
  return <><Block title={t('Background')}><Choices label={t('Background')} className="pics" value={base} onChange={setBase} options={BASES().map(([v, name]) => ({ v, name }))} render={o => <><img src={thumb(`base-${o.v || 'outline'}`)} alt="" width={84} height={56} loading="lazy" /><span>{o.name}</span></>} /></Block>
    <Block title={t('Lines')}><Toggles set={LINES()} /><Slide label={t('Line thickness')} value={thickness} min={.5} max={2} step={.25} format={v => v.toLocaleString(config.language, { minimumFractionDigits: 2 })} onChange={v => act().edit(() => ({ thickness: v }), 'thickness')} /></Block>
    <Block title={t('Labels')}><Toggles set={LABELS()} /></Block>
    <Block title={t('Grid')}><Seg label={t('Grid')} value={grid} onChange={v => act().edit(d => ({ on: { ...d.on, grid: v !== 'off' }, gridspace: v === 'off' || v === 'auto' ? '' : v }))} options={[{ v: 'off', t: t('Off') }, { v: 'auto', t: t('Auto') }, { v: '1', t: '1°' }, { v: '5', t: '5°' }, { v: '10', t: '10°' }]} />{grid !== 'off' && <Toggle label={t('Grid labels')} on={!hidden} onChange={v => act().edit(() => ({ hideGridLabels: !v }))} />}</Block>
    {themes.length > 0 && <Block title={t('Themes')}><Toggles set={themes} />{config.ecology && <p className="quiet">{t('The map carries the credit these datasets require.')} <a href={`${config.base}/data-credits`} target="_blank" rel="noopener">{t('Data credits')}</a></p>}</Block>}
    <Block title={t('Rotation')}><Slide label={t('Turn the map')} value={rotation} min={0} max={355} step={5} usual={0} format={v => `${v}°`} onChange={v => act().edit(() => ({ rotation: v, crop: '' }), 'rotation')} /></Block></>;
}

/* ---- Projection ---- */
export const shortName = (key: string) => ({ 'epsg:4326': t('Geographic'), 'esri:102009': t('North America'), 'esri:102015': t('South America'), 'esri:102014': t('Europe'), 'esri:102012': t('Asia'), 'esri:102024': t('Africa'), 'epsg:3112': t('Australia'), 'epsg:102017': t('North Pole'), 'epsg:102019': t('South Pole'), 'epsg:54030': t('World Robinson'), 'epsg:3395': t('World Mercator') }[key] ?? key);
export function ProjectionPicker() {
  const now = useDoc(d => d.projection), origin = useDoc(d => d.origin), points = useDoc(d => d.points), best = useMemo(() => suggested(places(act().doc)), [points]);
  return <><Choices label={t('Projection')} className="pics" value={now} onChange={v => setProjection(v)} options={config.projections.map(p => ({ v: p.key, name: p.name }))} render={o => <><img src={thumb(`projection-${o.v.split(':')[1]}`)} alt="" width={84} height={56} loading="lazy" /><span>{shortName(o.v)}</span>{best === o.v && <em>{t('Fits your data')}</em>}</>} />
    {now in ORIGINS && <Origin key={now} now={now} origin={origin} />}</>;
}
function Origin({ now, origin }: { now: string; origin: string }) {
  const [v, setV] = useState(Number(origin || ORIGINS[now])), timer = useRef(0);
  useEffect(() => setV(Number(origin || ORIGINS[now])), [origin]);
  return <Slide label={t('Central longitude')} value={v} min={-180} max={180} usual={Number(ORIGINS[now])} onReset={() => { clearTimeout(timer.current); setV(Number(ORIGINS[now])); resetOrigin(); }} format={x => `${x}°`} onChange={x => { setV(x); clearTimeout(timer.current); timer.current = window.setTimeout(() => setProjection(now, String(x)), 250); }} />;
}

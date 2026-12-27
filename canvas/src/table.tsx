import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, Ellipsis, Eraser, MapPin, Plus, Search, Trash2, Upload, X } from 'lucide-react';
import { act, useDoc, useStore } from './store';
import { frameOf, mapping, settled } from './geo';
import { cells, readRow, readRows, suggestFix } from './coords';
import { ACCEPT, addLayer, importAny, importText, problems, setLine } from './actions';
import { reason, StyleButton, TemplateLink } from './panel';
import { rgb } from './markers';
import { Btn, FileButton, Menu, cx, useWidth, NARROW } from './ui';
import { n, num, t } from './i18n';
import type { PointLayer, Row } from './types';

/* Rows have a fixed height and only the visible ones exist, so a layer with thousands of records stays quick. */
type Item = { type: 'layer'; l: PointLayer; open: boolean } | { type: 'row'; l: PointLayer; r: Row } | { type: 'new'; l: PointLayer };
const HEAD = 40;
const dms = /[NSEWO°ºdms′']/i;
/** What the two cells show: the numbers as typed, or their decimal reading when they were typed in degrees and minutes. */
export function pair(r: Row): [string, string] {
  if (r.lat !== undefined && r.lon !== undefined && dms.test(r.raw)) return [String(+r.lat.toFixed(6)), String(+r.lon.toFixed(6))];
  const p = r.raw.trim().split(/[,;\t]/).map(s => s.trim()), q = p.length > 1 ? p : r.raw.trim().split(/\s+/);
  return [q[0] ?? '', q.slice(1).filter(Boolean).join(' ')];
}
type Cell = { id: string; line: number; col: 0 | 1 };

function RowView({ l, r, top, h, go, want }: { l: PointLayer; r?: Row; top: number; h: number; go: (from: Cell, by: number, col: 0 | 1) => void; want: Cell | null }) {
  const line = r?.line ?? -1, hot = useStore(s => !!r && s.hover?.id === l.id && s.hover.line === r.line), on = useStore(s => !!r && s.focus?.id === l.id && s.focus.line === r.line), a = useRef<HTMLInputElement>(null), b = useRef<HTMLInputElement>(null);
  const val = r ? pair(r) : ['', ''], fix = r?.error ? suggestFix(r) : null;
  useLayoutEffect(() => { if (want && want.id === l.id && want.line === line) { const el = want.col ? b.current : a.current; if (el && document.activeElement !== el) { el.focus({ preventScroll: true }); el.select(); } } }, [want]);
  const commit = () => {
    const x = a.current!.value.trim(), y = b.current!.value.trim(); if (x === val[0] && y === val[1]) return;
    if (r) setLine(l.id, r.line, x || y ? `${x}, ${y}` : null);
    else if (x && y) { const now = act().doc.points.find(p => p.id === l.id)!; act().patch('points', l.id, { data: now.data.trim() ? `${now.data.trimEnd()}\n${x}, ${y}` : `${x}, ${y}` }, ''); a.current!.value = b.current!.value = ''; }
  };
  const key = (col: 0 | 1) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    const el = e.currentTarget, here: Cell = { id: l.id, line, col }, move = (by: number, c: 0 | 1) => { e.preventDefault(); commit(); go(here, by, c); };
    if (e.key === 'ArrowDown' || e.key === 'Enter') { const back = e.shiftKey && e.key === 'Enter'; if (e.key === 'Enter' && !r && !back) move(0, col === 0 && el.value ? 1 : 0); else move(back ? -1 : 1, col); }
    else if (e.key === 'ArrowUp') move(-1, col);
    else if (e.key === 'ArrowRight' && col === 0 && el.selectionStart === el.value.length) move(0, 1);
    else if (e.key === 'ArrowLeft' && col === 1 && el.selectionEnd === 0) move(0, 0);
    else if (e.key === 'Escape') { el.value = val[col]; el.select(); e.stopPropagation(); }
  };
  // A block copied from a spreadsheet fills down from here, as it would in the spreadsheet.
  const paste = (e: React.ClipboardEvent) => {
    const s = e.clipboardData.getData('text'); if (!/[\n\t]/.test(s.trim())) return; e.preventDefault();
    const block = cells(s.trim()); if (block[0].length > 2) { void importText(s); return; }
    const rows = block.map(c => c.join(', ')), now = act().doc.points.find(p => p.id === l.id)!;
    if (block[0].length === 1 && readRow(rows[0]).error === 'pair') { void importText(s); return; }
    const all = now.data.trim() ? now.data.trimEnd().split(/\r?\n/) : []; all.splice(r ? r.line : all.length, r ? rows.length : 0, ...rows);
    act().patch('points', l.id, { data: all.join('\n') }, '');
  };
  const cell = { className: 'cell', spellCheck: false, onBlur: commit, onPaste: paste, onFocus: (e: React.FocusEvent<HTMLInputElement>) => { e.target.select(); act().set({ sel: { kind: 'points', id: l.id }, ...(r ? { focus: { id: l.id, line: r.line } } : {}) }); } };
  return <div role="row" className={cx('rec', hot && 'hot', on && 'on', r?.error && 'err', !r && 'new')} style={{ top, height: h }} onMouseEnter={() => r && !r.error && act().set({ hover: { id: l.id, line: r.line } })} onMouseLeave={() => act().set({ hover: null })}>
    <span className="n" role="rowheader">{r ? r.line + 1 : <Plus size={12} />}</span>
    <span role="cell"><input key={`a${val[0]}`} ref={a} {...cell} defaultValue={val[0]} placeholder={r ? '' : t('Latitude')} aria-label={r ? t('Latitude, line {n}', { n: line + 1 }) : t('New latitude')} onKeyDown={key(0)} /></span>
    <span role="cell"><input key={`b${val[1]}`} ref={b} {...cell} defaultValue={val[1]} placeholder={r ? '' : t('Longitude')} aria-label={r ? t('Longitude, line {n}', { n: line + 1 }) : t('New longitude')} onKeyDown={key(1)} /></span>
    <span role="cell" className="as">{r?.error ? <><AlertTriangle size={13} /><em title={`${r.raw.trim()} · ${reason(r)}`}>{reason(r)}</em>{fix && <button type="button" className="fix" onClick={() => setLine(l.id, r.line, fix)}>{t('Use {fix}', { fix })}</button>}</> : r && dms.test(r.raw) ? <em title={r.raw}>{r.raw.trim()}</em> : null}</span>
    {r ? <span role="cell" className="rm"><button type="button" className="del" aria-label={t('Delete line {n}', { n: line + 1 })} onClick={() => setLine(l.id, r.line, null)}><X size={13} /></button></span> : <span />}</div>;
}
function LayerHead({ l, open, toggle, top }: { l: PointLayer; open: boolean; toggle: () => void; top: number }) {
  const name = l.title || t('Untitled layer');
  return <div className="grp" role="row" style={{ top, height: HEAD, '--c': rgb(l.color) } as React.CSSProperties}><span role="cell"><button type="button" className="tw" aria-expanded={open} aria-label={open ? t('Close {name}', { name }) : t('Open {name}', { name })} onClick={toggle}>{open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</button><StyleButton l={l} kind="points" />
    <input className="name" value={l.title} maxLength={200} placeholder={t('Legend text')} aria-label={t('Legend text')} onChange={e => act().patch('points', l.id, { title: e.target.value })} /><small>{num(problems(l.data))}</small>
    <Menu align="end" trigger={<button type="button" className="tw" aria-label={t('More for {name}', { name })}><Ellipsis size={16} /></button>} items={[{ label: t('Add by clicking the map'), icon: MapPin, on: () => act().set({ sel: { kind: 'points', id: l.id }, tool: 'point', sheet: false }) }, { label: t('Clear its data'), icon: Eraser, disabled: !l.data, on: () => act().patch('points', l.id, { data: '' }, '') }, '-', { label: t('Remove layer'), icon: Trash2, danger: true, on: () => act().remove('points', l.id) }]} /></span></div>;
}
export function TableTab() {
  const points = useDoc(d => d.points), H = useWidth() < NARROW ? 42 : 30, [q, setQ] = useState(''), [only, setOnly] = useState(false), [near, setNear] = useState(false), [shut, setShut] = useState<Record<string, boolean>>({});
  const frame = useStore(s => near && !s.moving ? s.doc.bbox + s.doc.projection : ''), focus = useStore(s => s.focus), hover = useStore(s => s.hover), box = useRef<HTMLDivElement>(null), [view, setView] = useState({ top: 0, h: 600 }), [want, setWant] = useState<Cell | null>(null);
  const bad = useMemo(() => points.reduce((a, l) => a + readRows(l.data).filter(r => r.error).length, 0), [points]), total = useMemo(() => points.reduce((a, l) => a + problems(l.data), 0), [points]);
  useEffect(() => { if (!bad) setOnly(false); }, [bad]);
  useLayoutEffect(() => { const el = box.current!, o = new ResizeObserver(() => setView(v => ({ ...v, h: el.clientHeight }))); o.observe(el); return () => o.disconnect(); }, []);
  const { items, tops, height } = useMemo(() => {
    const d = act().doc, m = near && settled(d) ? mapping(frameOf(d)) : null, s = q.trim().toLowerCase(), items: Item[] = [], tops: number[] = []; let y = 0;
    const put = (i: Item, h: number) => { items.push(i); tops.push(y); y += h; };
    for (const l of points) {
      const named = l.title.toLowerCase().includes(s), rows = readRows(l.data).filter(r => (!only || r.error) && (!s || named || r.raw.toLowerCase().includes(s)) && (!m || (() => { const p = r.error ? null : m.toPixel(r.lon!, r.lat!); return !!p && p[0] >= 0 && p[1] >= 0 && p[0] <= d.width && p[1] <= d.height; })()));
      if ((only || near || (s && !named)) && !rows.length) continue;
      const open = !shut[l.id]; put({ type: 'layer', l, open }, HEAD); if (!open) continue;
      for (const r of rows) put({ type: 'row', l, r }, H); if (!only && !near && !s) put({ type: 'new', l }, H);
    }
    return { items, tops, height: y };
  }, [points, q, only, near, frame, shut, H]);
  const find = (id: string, line: number) => items.findIndex(i => i.l.id === id && (line < 0 ? i.type === 'new' : i.type === 'row' && i.r.line === line));
  const reveal = (i: number) => { const el = box.current!, y = tops[i]; if (i < 0) return; if (y < el.scrollTop + HEAD) el.scrollTop = y - HEAD; else if (y + H > el.scrollTop + el.clientHeight) el.scrollTop = y + H - el.clientHeight + 4; };
  useEffect(() => { if (focus && document.activeElement?.className !== 'cell') reveal(find(focus.id, focus.line)); }, [focus]);
  useEffect(() => { if (hover && !box.current!.matches(':hover')) reveal(find(hover.id, hover.line)); }, [hover]);
  useEffect(() => { if (want) reveal(find(want.id, want.line)); }, [want, items]);
  const go = (from: Cell, by: number, col: 0 | 1) => {
    let i = find(from.id, from.line); const step = Math.sign(by); if (step) do i += step; while (items[i]?.type === 'layer');
    const to = items[i]; if (to && to.type !== 'layer') setWant({ id: to.l.id, line: to.type === 'row' ? to.r.line : -1, col });
  };
  const pinned = items.map((x, i) => x.type === 'layer' && tops[i] <= view.top ? i : -1).filter(i => i >= 0).at(-1), shown = items.map((x, i) => ({ x, i })).filter(({ i }) => tops[i] > view.top - 400 && tops[i] < view.top + view.h + 400);
  return <div className="table"><div className="bar"><label className="find"><Search size={15} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={t('Filter')} aria-label={t('Filter the table')} /></label><button type="button" className="chip" aria-pressed={near} onClick={() => setNear(!near)}>{t('In view only')}</button>{bad > 0 && <button type="button" className="chip warn" aria-pressed={only} onClick={() => setOnly(!only)}><AlertTriangle size={13} />{n(bad, '{n} problem', '{n} problems')}</button>}</div>
    <div className="grid" ref={box} onScroll={e => setView({ top: e.currentTarget.scrollTop, h: e.currentTarget.clientHeight })}>
      <div role="table" aria-label={t('Records')} aria-rowcount={items.length} style={{ height, position: 'relative' }}>
        {shown.map(({ x, i }) => i === pinned ? null : x.type === 'layer' ? <LayerHead key={x.l.id} l={x.l} open={x.open} toggle={() => setShut({ ...shut, [x.l.id]: x.open })} top={tops[i]} /> : <RowView key={x.l.id + (x.type === 'row' ? x.r.line : 'new')} l={x.l} r={x.type === 'row' ? x.r : undefined} top={tops[i]} h={H} go={go} want={want} />)}
        {pinned !== undefined && (() => { const x = items[pinned] as Extract<Item, { type: 'layer' }>, next = items.findIndex((y, i) => i > pinned && y.type === 'layer'); return <LayerHead key={x.l.id} l={x.l} open={x.open} toggle={() => { setShut({ ...shut, [x.l.id]: x.open }); box.current!.scrollTop = tops[pinned]; }} top={Math.min(view.top, next < 0 ? Infinity : tops[next] - HEAD)} />; })()}
      </div>
      {!items.length && <p className="none">{points.length ? t('Nothing matches.') : t('Paste rows from a spreadsheet or drop a file here. Columns: name, latitude, longitude.')}</p>}
      <div className="acts"><Btn v="ghost" size="s" onClick={() => { const id = addLayer('points'); if (id) setWant({ id, line: -1, col: 0 }); }}><Plus size={15} />{t('Add a layer')}</Btn><FileButton v="ghost" size="s" accept={ACCEPT} onFile={f => void importAny(f)}><Upload size={15} />{t('Import a file')}</FileButton><TemplateLink /></div>
    </div>
    <footer>{n(total, '{n} record on the map', '{n} records on the map')}{points.length > 0 && <span>{n(points.length, '{n} layer', '{n} layers')}</span>}</footer></div>;
}

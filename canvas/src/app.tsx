import { useEffect, useRef, useState } from 'react';
import { ChevronDown, CircleHelp, Crop, Download, FilePlus, Fullscreen, FileText, FolderOpen, Globe, Hand, Info, Languages, Layers, LogIn, LogOut, MapPin, Maximize, MessageSquare, Minus, Moon, PaintBucket, PenTool, Plus, Redo2, Save, Search, Share2, SlidersHorizontal, Sun, Undo2, Upload, Users, Code, Undo, Table2, SquareDashed } from 'lucide-react';
import { act, fillWindow, isFull, useDoc, useStore, wholeView, zoomBy, zoomToData } from './store';
import { showSurroundings, useView } from './render';
import { setDark, useDark } from './theme';
import { config } from './config';
import { ACCEPT, finishDrawing, importAny, importText, useSaved, type RegionLevel } from './actions';
import { newMap, link, save, saveSettings, share, signIn, signOut } from './files';
import { Stage, nudge, type Inset } from './stage';
import { DataTab, ProjectionPicker, shortName, StyleTab } from './panel';
import { TableTab } from './table';
import { ExportDialog } from './export';
import { Dialogs } from './dialogs';
import { Palette, type Command_ } from './palette';
import { Btn, Icon, Menu, NARROW, Pop, Seg, Tip, cx, useKeys, useWidth, type Item } from './ui';
import { keep } from './persist';
import { toast } from 'sonner';
import type { XY } from './geo';
import type { State } from './store';
import type { Tool } from './types';
import { t } from './i18n';

const tools = (): { v: Tool; name: string; k: string; I: typeof Hand }[] => [{ v: 'move', name: t('Move'), k: 'V', I: Hand }, { v: 'point', name: t('Add points'), k: 'P', I: MapPin }, { v: 'region', name: t('Shade regions'), k: 'R', I: PaintBucket }, { v: 'draw', name: t('Draw'), k: 'D', I: PenTool }, { v: 'crop', name: t('Crop'), k: 'C', I: Crop }];
const SIDE = 304, TABLE = 'simplemappr.canvas.table', wide = () => { try { return Math.min(640, Math.max(380, Number(localStorage.getItem(TABLE)) || 460)); } catch { return 460; } };

function Brand() {
  const title = useDoc(d => d.title), saved = useSaved(), around = useView(v => v.surroundings), dark = useDark(s => s.dark), file = useRef<HTMLInputElement>(null), other = config.locales.filter(l => l.locale !== config.locale);
  const items: Item[] = [{ label: t('New map'), icon: FilePlus, on: newMap }, ...(config.user ? [{ label: t('My Maps'), icon: FolderOpen, on: () => act().set({ dialog: 'maps' }) }] : []), { label: t('Save'), icon: Save, k: 'Ctrl S', on: () => void save() }, '-',
    { label: t('Open a data or settings file'), icon: Upload, on: () => file.current!.click() }, { label: t('Download the settings'), icon: FileText, on: saveSettings }, { label: t('Show the surroundings'), checked: around, on: () => showSurroundings(!around) }, { label: t('Dark mode'), checked: dark, on: () => setDark(!dark) }, '-',
    { label: t('Classic editor'), icon: Undo, href: link('/'), on: keep }, ...(config.administrator ? [{ label: t('Administration'), icon: Users, href: `${link('/')}#tabs=%23map-admin`, on: keep }] : []), '-',
    { label: t('Help'), icon: CircleHelp, on: () => act().set({ dialog: 'help' }) }, { label: t('About'), icon: Info, on: () => act().set({ dialog: 'about' }) }, { label: t('Feedback'), icon: MessageSquare, on: () => act().set({ dialog: 'feedback' }) }, { label: 'API', icon: Code, on: () => act().set({ dialog: 'apidoc' }) },
    ...other.map(l => ({ label: l.native, icon: Languages, href: `${config.base}/beta?locale=${l.locale}`, on: keep })), '-',
    ...(config.user ? [{ label: t('Sign out {name}', { name: config.user }), icon: LogOut, on: signOut }] : config.loginEnabled ? [{ label: t('Sign in'), icon: LogIn, on: signIn }] : [])];
  return <header className="brand"><Menu trigger={<button type="button" className="mark" aria-label={t('SimpleMappr menu')}><img src={`${config.base}/public/images/favicon.svg`} alt="" width={26} height={26} /><ChevronDown size={14} /></button>} items={items.at(-1) === '-' ? items.slice(0, -1) : items} /><input ref={file} type="file" hidden accept={ACCEPT} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importAny(f); }} />
    <div><input className="title-in" value={title} maxLength={100} placeholder={t('Untitled map')} aria-label={t('Map title')} onChange={e => act().edit(() => ({ title: e.target.value }), 'title')} /><small>{config.user ? saved ? t('Saved') : t('Not saved to My Maps') : t('Kept in this browser')}</small></div></header>;
}

export function App() {
  const tool = useStore(s => s.tool), tab = useStore(s => s.tab), sheet = useStore(s => s.sheet), dialog = useStore(s => s.dialog), past = useStore(s => s.past.length > 0), future = useStore(s => s.future.length > 0), projection = useDoc(d => d.projection), states = useDoc(d => !!d.on.stateprovinces), win = useWidth(), narrow = win < NARROW, full = useStore(isFull), dark = useDark(s => s.dark), Shade = dark ? Sun : Moon, shade = dark ? t('Light mode') : t('Dark mode');
  const [corners, setCorners] = useState<XY[]>([]), [shape, setShape] = useState<'POLYGON' | 'LINESTRING'>('POLYGON'), [level, setLevel] = useState<RegionLevel | null>(null), [tableW, setTableW] = useState(wide), [over, setOver] = useState(false), [growing, setGrowing] = useState(false), lv = level ?? (states ? 'stateprovinces_polygon' : 'countries');
  const pick = (v: Tool) => { setCorners([]); act().set(narrow ? { tool: v, sheet: false } : { tool: v }); }, set = (p: Partial<State>) => () => act().set(p), done = () => { if (finishDrawing(shape, corners)) setCorners([]); };
  // The map keeps the place it has beside the narrow sidebar. A wider sidebar slides over it.
  const width = tab === 'table' ? tableW : SIDE, compact = narrow || full, edge = narrow || (full && !sheet) ? 0 : width + 28, inset: Inset = narrow ? { l: 10, r: 10, t: 62, b: sheet ? innerHeight * .56 : 76 } : { l: SIDE + 28, r: 18, t: 62, b: 78 }, dock = full ? 14 : inset.l;
  // The tools make way for a wide sidebar, as far as the window has room for them.
  const push = Math.max(0, Math.min(edge - dock, win - dock - inset.r - (full ? 660 : 540)));
  useKeys({
    'mod+z': () => act().undo(), 'mod+shift+z': () => act().redo(), 'mod+y': () => act().redo(), 'mod+k': set({ dialog: 'search' }), 'mod+s': () => void save(), 'mod+d': set({ dialog: 'export' }), 'mod+e': set({ dialog: 'export' }),
    v: () => pick('move'), p: () => pick('point'), r: () => pick('region'), d: () => pick('draw'), c: () => pick('crop'), '0': () => zoomToData() || wholeView(), '+': () => nudge(() => zoomBy(2)), '=': () => nudge(() => zoomBy(2)), '-': () => nudge(() => zoomBy(.5)), '?': set({ dialog: 'help' }),
    enter: () => { if (tool === 'draw' && corners.length) done(); }, backspace: () => { if (tool === 'draw') setCorners(corners.slice(0, -1)); },
    escape: () => { if (corners.length) setCorners([]); else if (act().tool !== 'move') pick('move'); else act().set({ sel: null, focus: null, sheet: false }); },
  });
  useEffect(() => { if (dialog) toast.dismiss(); }, [dialog]);
  // Rows copied from a spreadsheet can be pasted anywhere that is not a text field, and files dropped anywhere.
  useEffect(() => {
    const paste = (e: ClipboardEvent) => { if ((e.target as HTMLElement).closest?.('input,textarea,[role=dialog]')) return; const s = e.clipboardData?.getData('text'), f = e.clipboardData?.files[0]; if (f && !s) void importAny(f); else if (s) void importText(s); };
    const drag = (e: DragEvent) => { if (!e.dataTransfer?.types.includes('Files')) return; e.preventDefault(); setOver(true); }, leave = (e: DragEvent) => { if (!e.relatedTarget) setOver(false); }, drop = (e: DragEvent) => { if (!e.dataTransfer?.types.includes('Files')) return; e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) void importAny(f); };
    document.addEventListener('paste', paste); document.addEventListener('dragover', drag); document.addEventListener('dragleave', leave); document.addEventListener('drop', drop);
    return () => { document.removeEventListener('paste', paste); document.removeEventListener('dragover', drag); document.removeEventListener('dragleave', leave); document.removeEventListener('drop', drop); };
  }, []);
  const grow = (e: React.PointerEvent<HTMLDivElement>) => { const el = e.currentTarget, from = e.clientX - tableW; el.setPointerCapture(e.pointerId); setGrowing(true); const move = (m: PointerEvent) => setTableW(Math.min(640, Math.max(380, m.clientX - from))), up = () => { setGrowing(false); el.removeEventListener('pointermove', move); setTableW(w => { try { localStorage.setItem(TABLE, String(w)); } catch { /* storage is off */ } return w; }); }; el.addEventListener('pointermove', move); el.addEventListener('pointerup', up, { once: true }); };
  const run: Command_[] = [{ label: t('Add points'), icon: MapPin, k: 'P', on: () => pick('point') }, { label: t('Shade regions'), icon: PaintBucket, k: 'R', on: () => pick('region') }, { label: t('Draw'), icon: PenTool, k: 'D', on: () => pick('draw') }, { label: t('Crop'), icon: Crop, k: 'C', on: () => pick('crop') }, { label: t('Zoom to my data'), icon: Maximize, k: '0', on: () => zoomToData() || wholeView() }, { label: t('Show everything'), icon: SquareDashed, on: wholeView }, { label: t('Full screen'), icon: Fullscreen, on: fillWindow }, { label: shade, icon: Shade, on: () => setDark(!dark) }, { label: t('Edit as a table'), icon: Table2, on: set({ tab: 'table', sheet: true }) }, { label: t('Paste data'), icon: Upload, on: set({ dialog: 'paste' }) }, { label: t('Export'), icon: Download, k: 'Ctrl D', on: set({ dialog: 'export' }) }, { label: t('Save'), icon: Save, k: 'Ctrl S', on: () => void save() }, ...(config.user ? [{ label: t('My Maps'), icon: FolderOpen, on: set({ dialog: 'maps' }) }] : []), { label: t('New map'), icon: FilePlus, on: newMap }];
  const toggle = (to: State['tab']) => act().set(sheet && tab === to ? { sheet: false } : { tab: to, sheet: true, ...(narrow ? { tool: 'move' as const } : {}) });
  return <div className="app" data-narrow={narrow} data-sheet={sheet} data-full={full} data-growing={growing} data-dark={dark}>
    <Stage inset={inset} edge={edge} shape={shape} level={lv} corners={corners} setCorners={setCorners} narrow={narrow} />
    <aside className={cx('panel', tab)} aria-label={t('Map contents')} style={narrow ? undefined : { width }}><Brand />
      <Seg label={t('Panel')} value={tab} onChange={v => act().set({ tab: v as State['tab'] })} options={[{ v: 'data', t: t('Data') }, { v: 'table', t: t('Table') }, { v: 'style', t: t('Map style') }]} />
      <div className="body"><div style={narrow ? undefined : { width }}>{tab === 'table' ? <TableTab /> : <div className="scroll">{tab === 'data' ? <DataTab /> : <StyleTab />}</div>}</div></div>
      {tab === 'table' && !narrow && <div className="grow" role="separator" aria-orientation="vertical" aria-label={t('Table width')} aria-valuenow={tableW} aria-valuemin={380} aria-valuemax={640} tabIndex={0} onPointerDown={grow} onKeyDown={e => { const by = { ArrowLeft: -20, ArrowRight: 20 }[e.key]; if (by) { e.preventDefault(); setTableW(w => Math.min(640, Math.max(380, w + by))); } }} />}</aside>
    <div className="top"><div className="bar"><Icon label={t('Undo')} k="Ctrl Z" disabled={!past} onClick={() => act().undo()}><Undo2 size={17} /></Icon><Icon label={t('Redo')} k="Ctrl Y" disabled={!future} onClick={() => act().redo()}><Redo2 size={17} /></Icon></div>
      {!narrow && <Tip text={shade}><Btn v="solid" className="shade" aria-label={shade} onClick={() => setDark(!dark)}><Shade size={16} /></Btn></Tip>}<Btn v="solid" className="find-b" onClick={set({ dialog: 'search' })}><Search size={16} /><span>{t('Search')}</span>{' '}<kbd>Ctrl K</kbd></Btn><Btn v="solid" className="opt" aria-label={t('Save')} onClick={() => void save()}><Save size={16} /><span>{t('Save')}</span></Btn><Btn v="solid" className="opt" aria-label={t('Share')} onClick={() => void share()}><Share2 size={16} /><span>{t('Share')}</span></Btn><Btn v="pri" onClick={set({ dialog: 'export' })}><Download size={16} />{t('Export')}</Btn></div>
    <div className="dock-w" style={narrow ? undefined : { left: dock, right: inset.r, '--over': `${push}px` } as React.CSSProperties}>
      {tool !== 'move' && <div className="hint" role="status">{tool === 'point' ? t('Click the map to add a point') : tool === 'region' ? <Seg label={t('What to shade')} value={lv} onChange={v => setLevel(v as RegionLevel)} options={[{ v: 'countries', t: t('Countries') }, { v: 'stateprovinces_polygon', t: t('States and provinces') }]} /> : tool === 'crop' ? t('Drag over the part to export') : <><Seg label={t('What to draw')} value={shape} onChange={v => setShape(v as typeof shape)} options={[{ v: 'POLYGON', t: t('Area') }, { v: 'LINESTRING', t: t('Line') }]} /><span className="opt">{corners.length ? t('Double-click to finish') : t('Click to place corners')}</span>{corners.length > 1 && <Btn size="s" v="pri" onClick={done}>{t('Finish')}</Btn>}</>}<Btn size="s" v="ghost" onClick={() => pick('move')}>{t('Done')}</Btn></div>}
      <div className="dock" role="toolbar" aria-label={t('Tools')}>{compact && <><Icon label={t('Data')} side="top" on={sheet && tab === 'data'} onClick={() => toggle('data')}><Layers size={19} /></Icon><Icon label={t('Table')} side="top" on={sheet && tab === 'table'} onClick={() => toggle('table')}><Table2 size={19} /></Icon><Icon label={t('Map style')} side="top" on={sheet && tab === 'style'} onClick={() => toggle('style')}><SlidersHorizontal size={19} /></Icon><i /></>}
        {tools().filter(x => !narrow || !['move', 'crop'].includes(x.v)).map(x => <Icon key={x.v} label={x.name} k={x.k} side="top" on={tool === x.v} onClick={() => pick(narrow && tool === x.v ? 'move' : x.v)}><x.I size={19} /></Icon>)}<i />
        {!narrow && <><Icon label={t('Zoom out')} k="−" side="top" onClick={() => nudge(() => zoomBy(.5))}><Minus size={18} /></Icon><Icon label={t('Zoom in')} k="+" side="top" onClick={() => nudge(() => zoomBy(2))}><Plus size={18} /></Icon></>}<Icon label={t('Zoom to my data')} k="0" side="top" onClick={() => zoomToData() || wholeView()}><Maximize size={17} /></Icon><i />
        <Pop label={t('Projection')} side="top" align="end" w={392} trigger={<button type="button" className="proj-b" aria-label={t('Projection: {name}', { name: shortName(projection) })}><Globe size={17} /><span>{shortName(projection)}</span><ChevronDown size={14} /></button>}><h3>{t('Projection')}</h3><ProjectionPicker /></Pop></div></div>
    {over && <div className="dropz">{t('Drop to add it to the map')}</div>}
    <Palette run={run} /><ExportDialog open={dialog === 'export'} close={set({ dialog: '' })} /><Dialogs /></div>;
}

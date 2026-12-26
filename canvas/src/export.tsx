import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Download as Down, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { act, useDoc } from './store';
import { allowed, downloadForm, dpi, endpoint, fileName, outputSize, pxToMm, WORD } from './document';
import { download } from './api';
import { withPrintedSize } from './filemeta';
import { Btn, Modal, Pop, Seg, Spinner, Toggle } from './ui';
import { SizePicker } from './stage';
import { num, t } from './i18n';
import type { Embed } from './types';

const FORMATS = () => [
  { v: 'svg', name: 'SVG', note: t('Vector, for journals') }, { v: 'tif', name: 'TIFF', note: t('For print') }, { v: 'png', name: 'PNG', note: t('Documents and web') }, { v: 'jpg', name: 'JPEG', note: t('Smaller file') },
  { v: 'pnga', name: 'PNG', note: t('Clear background') }, { v: 'pptx', name: 'PowerPoint', note: t('A ready slide') }, { v: 'docx', name: 'Word', note: t('A ready figure') }, { v: 'kml', name: 'KML', note: 'Google Earth' },
];
const extension = (v: string) => v === 'pnga' ? 'png' : v;

/** A ruler in printed millimetres. */
function Rule({ mm, k, down }: { mm: number; k: number; down?: boolean }) {
  const label = [10, 20, 50, 100].find(s => s * k > 26) ?? 100, tick = [1, 5, 10, 50].find(s => s * k > 3.4) ?? 50, at: number[] = []; for (let i = 0; i <= mm + .01; i += tick) at.push(i);
  return <svg className="rule" width={down ? 20 : mm * k + 1} height={down ? mm * k + 1 : 20} aria-hidden="true">{at.map(i => { const p = Math.round(i * k) + .5, len = i % label === 0 ? 8 : i % (label / 2) === 0 ? 6 : 4; return <g key={i}><path d={down ? `M20 ${p}h${-len}` : `M${p} 20v${-len}`} />{i % label === 0 && i > 0 && <text {...(down ? { transform: `translate(8 ${p + 1})rotate(-90)`, textAnchor: 'middle' } : { x: p, y: 9, textAnchor: 'middle' })}>{i}</text>}</g>; })}</svg>;
}

export function ExportDialog({ open, close }: { open: boolean; close: () => void }) {
  const doc = useDoc(d => d), [name, setName] = useState(''), [real, setReal] = useState(false), [busy, setBusy] = useState(false), [shot, setShot] = useState<{ url: string; key: string } | null>(null), [fault, setFault] = useState(''), [drawing, setDrawing] = useState(false), [pane, setPane] = useState<HTMLDivElement | null>(null), [box, setBox] = useState({ w: 0, h: 0 });
  const kept = useRef<{ key: string; blob: Promise<Blob | null> } | null>(null), type = doc.filetype, kml = type === 'kml', svg = type === 'svg', [w, h] = outputSize(doc), ok = (f: number) => allowed(doc.width, doc.height, f), factor = ok(doc.factor) ? doc.factor : [5, 4, 3, 1].find(ok) ?? 1, mm = pxToMm(w), tall = pxToMm(h), base = fileName(name || doc.title), file = `${base}.${extension(type)}`;
  const set = (p: Partial<typeof doc>) => act().edit(() => p, 'export'), embed = (k: keyof Embed) => (v: boolean) => act().edit(d => ({ embed: { ...d.embed, [k]: v } }), 'export');
  // The preview is the file itself. Formats a browser cannot show are previewed as the PNG with the same settings.
  const shown = ['png', 'pnga', 'jpg', 'svg'].includes(type) ? type : 'png', build = (filetype: string) => { const f = downloadForm(doc, { filetype, factor, name: base }), key = `${filetype}|${[...f].filter(([k]) => k !== 'download_token' && k !== 'file_name').join('&')}`; return { f, key }; }, ask = build(shown);
  useEffect(() => {
    if (!open || shot?.key === ask.key) return; const c = new AbortController();
    const timer = window.setTimeout(async () => { setDrawing(true); setFault(''); try { const coming = download(endpoint(shown), ask.f, c.signal); kept.current = { key: ask.key, blob: coming.catch(() => null) }; const blob = await coming; if (c.signal.aborted) return; setShot(s => { if (s) URL.revokeObjectURL(s.url); return { url: URL.createObjectURL(blob), key: ask.key }; }); } catch (e) { if (!c.signal.aborted) setFault((e as Error).message); } finally { if (!c.signal.aborted) setDrawing(false); } }, 250);
    return () => { clearTimeout(timer); c.abort(); };
  }, [open, ask.key]);
  useLayoutEffect(() => { if (!pane) return; const o = new ResizeObserver(([e]) => setBox({ w: e.contentRect.width, h: e.contentRect.height })); o.observe(pane); return () => o.disconnect(); }, [pane]);
  const save = async () => {
    setBusy(true);
    try {
      const { f, key } = build(type); // A preview of the same file, finished or still on its way, is not asked for twice.
      let blob = (kept.current?.key === key ? await kept.current.blob : null) ?? await download(endpoint(type), f);
      blob = await withPrintedSize(blob, type, w * factor, h * factor, mm);
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      toast.success(t('{file} downloaded', { file })); close();
    } catch (e) { toast.error(t('The download failed'), { description: (e as Error).message }); } finally { setBusy(false); }
  };
  const note = svg ? t('SVG leaves out the legend, scale bar and relief background.') : kml ? t('KML carries your points and shapes only, without the map.') : type === 'pptx' ? t('PowerPoint fits the map to the slide, whatever its printed size.') : type === 'docx' && mm > WORD ? t('A Word page has room for {n} mm, so the map is made narrower to fit.', { n: WORD }) : '';
  const k = real ? 96 / 25.4 : Math.max(.2, Math.min((box.w - 34) / mm, (box.h - 34) / tall)), res = dpi(factor);
  return <Modal open={open} close={close} title={t('Export')} className="export">
    <div className="ex"><div className="ex-pane"><div className="ex-paper" ref={setPane} data-real={real}>{box.w > 0 && <div className="ex-fig" style={{ gridTemplateColumns: `20px ${mm * k}px`, gridTemplateRows: `20px ${tall * k}px` }}><span /><Rule mm={mm} k={k} /><Rule mm={tall} k={k} down /><div className="ex-img" data-clear={type === 'pnga'} data-busy={drawing}>{shot && <img src={shot.url} alt={t('Preview of the exported file')} />}{drawing && <Spinner />}</div></div>}{fault && <p className="fault still" role="alert"><TriangleAlert size={16} />{fault}</p>}</div>
        <div className="ex-under"><span>{Math.round(mm)} × {Math.round(tall)} mm{doc.crop && ` · ${t('cropped')}`}</span><Seg label={t('Preview size')} value={real ? 'real' : 'fit'} onChange={v => setReal(v === 'real')} options={[{ v: 'fit', t: t('Fit') }, { v: 'real', t: t('Printed size') }]} /></div></div>
      <div className="ex-form"><div className="formats" role="radiogroup" aria-label={t('File type')}>{FORMATS().map(f => <button key={f.v} type="button" role="radio" aria-checked={type === f.v} onClick={() => set({ filetype: f.v })}><b>{f.name}</b><small>{f.note}</small></button>)}</div>
        <div className="fld"><span>{t('Printed size')}</span><Pop label={t('Printed size')} side="left" w={340} trigger={<button type="button" className="select">{Math.round(pxToMm(doc.width))} × {Math.round(pxToMm(doc.height))} mm</button>}><SizePicker /></Pop></div>
        {!kml && <><div className="fld"><span>{t('Resolution')}</span><Seg label={t('Resolution')} value={String(factor)} onChange={v => set({ factor: +v })} options={[1, 3, 4, 5].map(f => ({ v: String(f), t: `${f}×`, off: !ok(f) }))} />
            <p className="quiet">{svg ? t('SVG stays sharp at any size. A higher number draws finer lines.') : <>{num(Math.round(w * factor))} × {num(Math.round(h * factor))} px, {res} dpi. {res >= 500 ? t('Enough for line art.') : res >= 300 ? t('Enough for most journals.') : t('For screens. Journals ask for 300 dpi or more.')}</>}</p></div>
          <div className="toggles">{!svg && <><Toggle label={t('Legend')} on={doc.embed.legend} onChange={embed('legend')} /><Toggle label={t('Scale bar')} on={doc.embed.scalebar} onChange={embed('scalebar')} /></>}<Toggle label={t('Border')} on={doc.embed.border} onChange={embed('border')} />{factor > 1 && <Toggle label={t('Thicken lines with the resolution')} hint={t('Off, lines get finer as the resolution grows.')} on={doc.embed.scalelinethickness} onChange={embed('scalelinethickness')} />}</div></>}
        {note && <p className="note"><TriangleAlert size={15} />{note}</p>}
        <label className="field">{t('File name')}<span className="fname"><input className="input" value={name} placeholder={fileName(doc.title)} maxLength={30} onChange={e => setName(e.target.value)} /><i>.{extension(type)}</i></span></label>
        <Btn v="pri" className="ex-go" disabled={busy} onClick={() => void save()}>{busy ? <Spinner /> : <Down size={17} />}{busy ? t('Building the file') : t('Download {name}', { name: FORMATS().find(f => f.v === type)?.name ?? type })}</Btn></div></div></Modal>;
}

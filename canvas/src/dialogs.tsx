import { useEffect, useMemo, useState } from 'react';
import { Copy, Download, ExternalLink, FolderOpen, LogIn, Search, Share2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { act, useStore } from './store';
import { config } from './config';
import { deleteMap, fragment, listMaps, shareMap, unshareMap, type SavedMap } from './api';
import { copy, open as openMap, save, signIn } from './files';
import { ACCEPT, importAny, importText } from './actions';
import { Btn, FileButton, Icon, Modal, Spinner, cx } from './ui';
import { t } from './i18n';

const absolute = (url: string) => new URL(url, location.href).href;
const day = (s: number) => new Date(s * 1000).toLocaleDateString(config.language, { year: 'numeric', month: 'short', day: 'numeric' });
const close = () => act().set({ dialog: '' });

function Maps() {
  const [list, setList] = useState<SavedMap[] | null>(null), [fault, setFault] = useState(''), [q, setQ] = useState(''), [at, setAt] = useState(0), [sure, setSure] = useState(0), [busy, setBusy] = useState(false);
  const refresh = () => listMaps().then(setList, e => setFault((e as Error).message)); useEffect(() => { void refresh(); }, []);
  const seen = useMemo(() => (list ?? []).filter(m => m.title.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => (b.updated ?? b.created) - (a.updated ?? a.created)), [list, q]), m = seen.find(x => x.mid === at) ?? seen[0];
  const run = async (f: () => Promise<unknown>) => { setBusy(true); try { await f(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } };
  const go = (mid: number) => run(async () => { await openMap(mid); close(); });
  if (fault) return <p className="note">{fault}</p>; if (!list) return <p className="wait"><Spinner />{t('Loading your maps')}</p>;
  if (!list.length) return <p className="quiet">{t('You have no saved maps yet. Press Ctrl S to save the one you are working on.')}</p>;
  return <div className="maps"><div className="maps-l"><label className="find"><Search size={15} /><input data-first value={q} onChange={e => setQ(e.target.value)} placeholder={t('Find a map')} aria-label={t('Find a map')} /></label>
    <ul role="listbox" aria-label={t('My Maps')} tabIndex={0} onKeyDown={e => { const i = seen.indexOf(m!); if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt(seen[Math.max(0, Math.min(seen.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].mid); } if (e.key === 'Enter' && m) void go(m.mid); }}>{seen.map(x => <li key={x.mid} role="option" aria-selected={x === m} onClick={() => { setAt(x.mid); setSure(0); }} onDoubleClick={() => void go(x.mid)}><b>{x.title}</b><small>{day(x.updated ?? x.created)}{x.share && ` · ${t('Shared')}`}</small></li>)}{!seen.length && <li className="none">{t('No title matches “{q}”.', { q })}</li>}</ul></div>
    {m && <div className="maps-r"><div className="maps-p"><img key={m.mid} src={`${config.base}/map/${m.mid}.png`} alt={m.title} /></div><h3>{m.title}</h3><p className="quiet">{t('Created {date}', { date: day(m.created) })}{m.updated ? `, ${t('last saved {date}', { date: day(m.updated) })}` : ''}</p>
      <div className="maps-a"><Btn v="pri" disabled={busy} onClick={() => void go(m.mid)}><FolderOpen size={16} />{t('Open')}</Btn>{m.share ? <><Btn onClick={() => void copy(absolute(m.share!))}><Copy size={16} />{t('Copy link')}</Btn><Btn disabled={busy} onClick={() => void run(async () => { await unshareMap(m.sid!); const s = act().saved; if (s?.mid === m.mid) useStore.setState({ saved: { ...s, share: null } }); await refresh(); })}>{t('Stop sharing')}</Btn></> : <Btn disabled={busy} onClick={() => void run(async () => { const r = await shareMap(m.mid), s = act().saved; if (s?.mid === m.mid) useStore.setState({ saved: { ...s, share: r.url } }); await refresh(); await copy(absolute(r.url)); })}><Share2 size={16} />{t('Share')}</Btn>}
        <a className="btn" data-v="soft" href={`${config.base}/usermap/${m.mid}/settings.json`} download><Download size={16} />{t('Settings file')}</a>
        <Btn className="danger" disabled={busy} onClick={() => sure === m.mid ? void run(async () => { await deleteMap(m.mid); if (act().saved?.mid === m.mid) useStore.setState({ saved: null, savedText: '' }); setSure(0); await refresh(); toast(t('Map deleted')); }) : setSure(m.mid)}><Trash2 size={16} />{sure === m.mid ? t('Delete for good?') : t('Delete')}</Btn></div></div>}</div>;
}
const Line = ({ label, value }: { label: string; value: string }) => <label className="field">{label}<span className="fname"><input className="input" readOnly value={value} onFocus={e => e.target.select()} /><Icon label={t('Copy')} onClick={e => { e.preventDefault(); void copy(value); }}><Copy size={16} /></Icon></span></label>;
function Share() {
  const saved = useStore(s => s.saved), url = saved?.share ? absolute(saved.share) : ''; if (!url) return null;
  return <><Line label={t('Link')} value={url} /><Line label={t('Picture for a web page')} value={`<img src="${url}.png" alt="">`} />
    <div className="kinds"><span>{t('Other formats')}</span>{[['svg', 'SVG'], ['kml', 'KML'], ['json', 'GeoJSON']].map(([x, name]) => <Btn key={x} size="s" onClick={() => void copy(`${url}.${x}`)}><Copy size={14} />{name}</Btn>)}</div>
    <p className="quiet">{t('Anyone with the link can see this map. It always shows the version you saved last.')}</p>
    <footer><Btn onClick={async () => { try { const m = (await listMaps()).find(x => x.mid === saved!.mid); if (m?.sid) await unshareMap(m.sid); useStore.setState({ saved: { ...saved!, share: null } }); close(); toast(t('The link no longer works')); } catch (e) { toast.error((e as Error).message); } }}>{t('Stop sharing')}</Btn><a className="btn" data-v="pri" href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} />{t('Open the link')}</a></footer></>;
}
function Title() {
  const [v, setV] = useState(''); return <form className="stack" onSubmit={e => { e.preventDefault(); if (!v.trim()) return; act().edit(() => ({ title: v.trim() })); close(); void save(); }}><label className="field">{t('Title')}<input data-first className="input" value={v} maxLength={100} onChange={e => setV(e.target.value)} /></label><footer><Btn onClick={close}>{t('Cancel')}</Btn><Btn v="pri" type="submit" disabled={!v.trim()}>{t('Save')}</Btn></footer></form>;
}
function Paste() {
  const [v, setV] = useState('');
  return <><textarea data-first className="input mono" rows={10} spellCheck={false} aria-label={t('Data')} value={v} onChange={e => setV(e.target.value)} placeholder={'Canis lupus, 52.87, -118.08\nCanis lupus, 44.6, -110.5\nCanis latrans, 39.55, -105.78'} />
    <p className="quiet">{t('Rows with a name, latitude and longitude become one layer per name. Columns can have headings, as in GBIF downloads. WKT, GeoJSON and KML work too.')}</p>
    <footer><FileButton accept={ACCEPT} onFile={f => { close(); void importAny(f); }}>{t('Choose a file')}</FileButton><Btn v="pri" disabled={!v.trim()} onClick={() => { close(); void importText(v); }}>{t('Add to the map')}</Btn></footer></>;
}
function Help() {
  const keys: [string, string][] = [['V', t('Move')], ['P', t('Add points')], ['R', t('Shade regions')], ['D', t('Draw')], ['C', t('Crop')], ['+ −', t('Zoom')], ['0', t('Zoom to my data')], ['← ↑ ↓ →', t('Move the map, when it has focus')], ['Ctrl K', t('Search everything')], ['Ctrl Z, Ctrl Y', t('Undo, redo')], ['Ctrl S', t('Save')], ['Ctrl D', t('Export')], ['Esc', t('Back to Move')]];
  const parts: [string, string][] = [
    [t('Coordinates'), t('One pair per line, latitude first: 45.42, -75.69 or 45°25\'12"N, 75°41\'24"W. Lines that cannot be placed are listed under the layer, with a fix when there is an obvious one.')],
    [t('Spreadsheets'), t('Copy cells from Excel or Google Sheets and paste them onto the map or into the table. In the table, the arrow keys and Enter move between cells.')],
    [t('Regions'), t('Click places on the map or type their names. Countries and states need separate layers; the editor starts a new one when it has to.')],
    [t('Printed size'), t('Set the size the figure will have on the page first. Text and symbols keep their printed size, so you see how readable they will be.')],
    [t('The two editors'), t('The classic editor opens on the same map. The same settings give the same picture in both, because the same server draws it.')],
  ];
  return <div className="help"><div>{parts.map(([h, p]) => <section key={h}><h3>{h}</h3><p>{p}</p></section>)}</div><table><caption>{t('Shortcuts')}</caption><tbody>{keys.map(([k, v]) => <tr key={k}><th scope="row"><kbd>{k}</kbd></th><td>{v}</td></tr>)}</tbody></table></div>;
}
function Fragment({ name }: { name: string }) {
  const [html, setHtml] = useState(''), [fault, setFault] = useState(''); useEffect(() => { fragment(name).then(setHtml, e => setFault((e as Error).message)); }, [name]);
  // Our own server's page fragment, the same one the classic editor shows in a tab.
  return fault ? <p className="note">{fault}</p> : html ? <div className="prose" dangerouslySetInnerHTML={{ __html: html }} /> : <p className="wait"><Spinner />{t('Loading')}</p>;
}
export function Dialogs() {
  const at = useStore(s => s.dialog), title = useStore(s => s.doc.title.trim()), info: Record<string, string> = { about: t('About SimpleMappr'), feedback: t('Feedback'), apidoc: 'API' };
  const D = (name: string, heading: string, body: React.ReactNode, className?: string, desc?: string) => at === name && <Modal open close={close} title={heading} desc={desc} className={className}>{body}</Modal>;
  return <>{D('maps', t('My Maps'), <Maps />, 'wide')}{D('share', t('Share this map'), <Share />)}{D('title', t('Name this map'), <Title />, 'small')}{D('paste', t('Paste data'), <Paste />)}{D('help', t('Help'), <Help />, 'wide')}
    {D('replace', t('Replace the saved map?'), <footer><Btn onClick={close}>{t('Cancel')}</Btn><Btn v="pri" onClick={() => { close(); void save(true); }}>{t('Replace it')}</Btn></footer>, 'small', t('You already have a map called “{title}”. Saving this one will replace it. To keep both, give this map another title.', { title }))}
    {D('signin', t('Sign in to save'), <footer><Btn onClick={close}>{t('Not now')}</Btn>{config.loginEnabled && <Btn v="pri" onClick={signIn}><LogIn size={16} />{t('Sign in')}</Btn>}</footer>, 'small', config.loginEnabled ? t('Saved maps and shared links belong to an account. This map comes with you when you sign in.') : t('Saving is not set up on this server. You can still download the map, or its settings as a file.'))}
    {Object.entries(info).map(([k, h]) => <span key={k}>{D(k, h, <Fragment name={k} />, cx('wide'))}</span>)}</>;
}

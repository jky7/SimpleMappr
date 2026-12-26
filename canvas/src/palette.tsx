import { useMemo, useState } from 'react';
import { Command } from 'cmdk';
import { Dialog } from 'radix-ui';
import { Check, PaintBucket, Search, type LucideIcon } from 'lucide-react';
import { act, setProjection, useDoc, useStore } from './store';
import { config } from './config';
import { shade } from './actions';
import { BASES, baseOf, findRegions, LABELS, LINES, setBase, setLayer, THEMES, useRegions } from './panel';
import { isState, placeKey } from './regions';
import { t } from './i18n';

export type Command_ = { label: string; icon: LucideIcon; k?: string; on: () => void };
export function Palette({ run }: { run: Command_[] }) {
  const open = useStore(s => s.dialog === 'search'), on = useDoc(d => d.on), base = useDoc(baseOf), projection = useDoc(d => d.projection), [q, setQ] = useState(''), { list } = useRegions(open), found = useMemo(() => findRegions(list, q, 14), [list, q]);
  const shut = () => { act().set({ dialog: '' }); setQ(''); }, go = (f: () => void) => () => { shut(); f(); }, tick = (v: boolean) => <span className="ck">{v && <Check size={15} />}</span>;
  const layers = (heading: string, set: [string, string][], suffix = '') => set.length > 0 && <Command.Group heading={heading}>{set.map(([k, name]) => <Command.Item key={k} value={`${name} ${suffix} ${k}`} onSelect={go(() => setLayer(k, !on[k]))}>{tick(!!on[k])}{name}</Command.Item>)}</Command.Group>;
  return <Dialog.Root open={open} onOpenChange={o => o || shut()}><Dialog.Portal><Dialog.Overlay className="scrim lite" /><Dialog.Content className="palette" aria-describedby={undefined}><Dialog.Title className="vh">{t('Search everything')}</Dialog.Title>
    <Command loop label={t('Search everything')}><div className="cmd-in"><Search size={18} /><Command.Input value={q} onValueChange={setQ} placeholder={t('Shade a place, switch a layer, change the projection')} /></div><Command.List><Command.Empty>{t('Nothing matches “{q}”.', { q })}</Command.Empty>
      {found.length > 0 && <Command.Group heading={t('Shade a place')} forceMount>{found.map(f => <Command.Item key={placeKey(f.place) + f.note} forceMount value={`${f.name} ${f.note} ${isState(f.place) ? placeKey(f.place) : 'country'}`} onSelect={go(() => shade(f.place))}><span className="ck"><PaintBucket size={15} /></span>{f.name}<small>{f.note}</small></Command.Item>)}</Command.Group>}
      <Command.Group heading={t('Do')}>{run.map(r => <Command.Item key={r.label} value={r.label} onSelect={go(r.on)}><span className="ck"><r.icon size={15} /></span>{r.label}{r.k && <kbd>{r.k}</kbd>}</Command.Item>)}</Command.Group>
      <Command.Group heading={t('Background')}>{BASES().map(([v, name]) => <Command.Item key={v} value={`${name} ${t('Background')}`} onSelect={go(() => setBase(v))}>{tick(base === v)}{name}</Command.Item>)}</Command.Group>
      {layers(t('Lines'), LINES())}{layers(t('Labels'), LABELS(), t('Labels'))}{layers(t('Themes'), THEMES())}
      <Command.Group heading={t('Projection')}>{config.projections.map(p => <Command.Item key={p.key} value={`${p.name} ${t('Projection')}`} onSelect={go(() => setProjection(p.key))}>{tick(projection === p.key)}{p.name}</Command.Item>)}</Command.Group>
    </Command.List></Command></Dialog.Content></Dialog.Portal></Dialog.Root>;
}

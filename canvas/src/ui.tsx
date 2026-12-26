import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Slider as RS, Switch as RSw, Popover as RP, Dialog as RD, Tooltip as RT, DropdownMenu as RM, ToggleGroup as RTG } from 'radix-ui';
import { HexColorPicker } from 'react-colorful';
import { Check, ChevronDown, RotateCcw, X, type LucideIcon } from 'lucide-react';
import { t } from './i18n';
import { fromHex, Marker, rgb, shapes, toHex } from './markers';
import { swatches } from './colors';
import type { Kind } from './types';

export const cx = (...a: unknown[]) => a.filter(Boolean).join(' ');
type ButtonProps = ComponentProps<'button'> & { v?: 'soft' | 'pri' | 'ghost' | 'solid'; size?: 's' };
export const Btn = ({ v = 'soft', size, className, ...p }: ButtonProps) => <button type="button" className={cx('btn', className)} data-v={v} data-size={size} {...p} />;
export const Tip = ({ text, k, side = 'bottom', children }: { text: string; k?: string; side?: 'top' | 'bottom' | 'left' | 'right'; children: ReactNode }) => (
  <RT.Root><RT.Trigger asChild>{children}</RT.Trigger><RT.Portal><RT.Content className="tip" side={side} sideOffset={7} collisionPadding={8}>{text}{k && <kbd>{k}</kbd>}</RT.Content></RT.Portal></RT.Root>);
type IconProps = ComponentProps<'button'> & { label: string; k?: string; side?: 'top' | 'bottom' | 'left' | 'right'; on?: boolean };
export const Icon = ({ label, k, side, on, className, children, ...p }: IconProps) => <Tip text={label} k={k} side={side}><button type="button" className={cx('ib', className)} aria-label={label} aria-pressed={on} {...p}>{children}</button></Tip>;

// Focus the panel, not its first field: that would open a phone's keyboard.
const calm = (e: Event) => { e.preventDefault(); (e.currentTarget as HTMLElement | null)?.focus(); };
type PopProps = { trigger: ReactNode; children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right'; align?: 'start' | 'center' | 'end'; w?: number; label: string; className?: string; open?: boolean; onOpenChange?: (o: boolean) => void };
export const Pop = ({ trigger, children, side = 'bottom', align = 'start', w = 280, label, className, open, onOpenChange }: PopProps) => (
  <RP.Root open={open} onOpenChange={onOpenChange}><RP.Trigger asChild>{trigger}</RP.Trigger><RP.Portal><RP.Content tabIndex={-1} aria-label={label} onOpenAutoFocus={calm} className={cx('pop', className)} side={side} align={align} sideOffset={8} collisionPadding={10} style={{ width: w }}>{children}</RP.Content></RP.Portal></RP.Root>);
type ModalProps = { open: boolean; close: () => void; title: string; desc?: ReactNode; children: ReactNode; className?: string };
export const Modal = ({ open, close, title, desc, children, className }: ModalProps) => (
  <RD.Root open={open} onOpenChange={o => o || close()}><RD.Portal><RD.Overlay className="scrim" /><RD.Content tabIndex={-1} onOpenAutoFocus={e => { const first = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-first]'); if (first && matchMedia('(pointer: fine)').matches) { e.preventDefault(); first.focus(); } else calm(e); }} className={cx('modal', className)} aria-describedby={undefined}>
    <header><div><RD.Title>{title}</RD.Title>{desc && <p>{desc}</p>}</div><RD.Close className="ib" aria-label={t('Close')}><X size={18} /></RD.Close></header>{children}</RD.Content></RD.Portal></RD.Root>);
export type Item = { label: string; icon?: LucideIcon; k?: string; on?: () => void; href?: string; danger?: boolean; checked?: boolean; disabled?: boolean } | '-';
export const Menu = ({ trigger, items, align = 'start', side }: { trigger: ReactNode; items: Item[]; align?: 'start' | 'end'; side?: 'top' | 'bottom' | 'right' }) => (
  <RM.Root><RM.Trigger asChild>{trigger}</RM.Trigger><RM.Portal><RM.Content className="menu" align={align} side={side} sideOffset={6} collisionPadding={8}>
    {items.map((i, at) => { if (i === '-') return <RM.Separator key={at} className="sep" />;
      const body = <>{i.icon ? <i.icon size={16} /> : i.checked !== undefined ? <Check size={16} style={{ opacity: i.checked ? 1 : 0 }} /> : null}<span>{i.label}</span>{i.k && <kbd>{i.k}</kbd>}</>;
      return i.href ? <RM.Item key={at} className="mi" asChild onSelect={() => i.on?.()}><a href={i.href}>{body}</a></RM.Item> : <RM.Item key={at} className="mi" disabled={i.disabled} data-danger={i.danger || undefined} onSelect={() => i.on?.()}>{body}</RM.Item>; })}
  </RM.Content></RM.Portal></RM.Root>);
type SlideProps = { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; format?: (v: number) => string; /** The usual value. A button to go back to it shows while the value is another. */ usual?: number; onReset?: () => void };
export const Slide = ({ label, value, min, max, step = 1, onChange, format = String, usual, onReset }: SlideProps) => (
  <div className="slide"><div className="slide-h"><span>{label}</span>{usual !== undefined && value !== usual && <Icon label={t('Reset to {v}', { v: format(usual) })} side="top" className="reset" onClick={e => { e.currentTarget.closest('.slide')!.querySelector<HTMLElement>('[role=slider]')!.focus(); (onReset ?? (() => onChange(usual)))(); }}><RotateCcw size={14} /></Icon>}<output>{format(value)}</output></div>
    <RS.Root className="slider" value={[value]} min={min} max={max} step={step} onValueChange={([v]) => onChange(v)}><RS.Track className="track"><RS.Range className="range" /></RS.Track><RS.Thumb className="thumbc" aria-label={label} aria-valuetext={format(value)} /></RS.Root></div>);
export const Toggle = ({ label, hint, on, onChange, disabled }: { label: string; hint?: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) => (
  <label className="toggle" data-disabled={disabled || undefined}><span>{label}{hint && <small>{hint}</small>}</span><RSw.Root className="switch" checked={on} onCheckedChange={onChange} disabled={disabled} aria-label={label}><RSw.Thumb className="knob" /></RSw.Root></label>);
export const Seg = ({ value, onChange, options, label }: { value: string; onChange: (v: string) => void; options: { v: string; t: ReactNode; off?: boolean }[]; label: string }) => (
  <RTG.Root type="single" className="seg" value={value} onValueChange={v => v && onChange(v)} aria-label={label}>{options.map(o => <RTG.Item key={o.v} value={o.v} disabled={o.off}>{o.t}</RTG.Item>)}</RTG.Root>);
/** Keeps what is typed until the field is left or Enter is pressed, then hands over a valid number. */
export function NumberField({ label, value, min, max, onChange, unit, step = 1 }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void; unit?: string; step?: number }) {
  const [s, setS] = useState(String(value)); useEffect(() => setS(String(value)), [value]);
  const commit = () => { if (s === String(value)) return; const v = Number(s.replace(',', '.')); if (s.trim() && Number.isFinite(v)) { const c = Math.min(max, Math.max(min, v)); onChange(c); setS(String(c)); } else setS(String(value)); };
  return <label className="numf"><span>{label}</span><span className="numb"><input className="input" inputMode="decimal" value={s} onChange={e => setS(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); onChange(Math.min(max, Math.max(min, value + (e.key === 'ArrowUp' ? step : -step)))); } }} />{unit && <i>{unit}</i>}</span></label>;
}
const roving = (e: React.KeyboardEvent<HTMLElement>) => {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!step) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=radio]:not(:disabled)')], to = all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length];
  e.preventDefault(); to?.focus(); to?.click();
};
/** A radio group drawn as a grid of pictures: one Tab stop, arrow keys inside. */
export function Choices<T extends string>({ label, value, options, onChange, className, render }: { label: string; value: T | null; options: { v: T; name: string }[]; onChange: (v: T) => void; className: string; render: (o: { v: T; name: string }) => ReactNode }) {
  const at = options.some(o => o.v === value) ? value : options[0]?.v;
  return <div className={className} role="radiogroup" aria-label={label} onKeyDown={roving}>{options.map(o => <button key={o.v} type="button" role="radio" aria-checked={o.v === value} aria-label={o.name} title={o.name} tabIndex={o.v === at ? 0 : -1} onClick={() => onChange(o.v)}>{render(o)}</button>)}</div>;
}
export const ShapePicker = ({ value, onChange }: { value: string; onChange: (s: string) => void }) => <Choices label={t('Marker')} className="shapes" value={value} onChange={onChange} options={shapes().map(s => ({ v: s.key, name: s.name }))} render={o => <Marker shape={o.v} size={14} box={20} color="current" />} />;
export function ColorPicker({ kind, value, onChange }: { kind: Kind; value: string; onChange: (c: string) => void }) {
  const [s, setS] = useState(value); useEffect(() => setS(value), [value]);
  const type = (v: string) => { setS(v); const p = v.trim().split(/[\s,]+/); if (p.length === 3 && p.every(x => /^\d{1,3}$/.test(x))) onChange(p.map(x => Math.min(255, +x)).join(' ')); };
  return <div className="color"><Choices label={t('Colour')} className="swatches" value={value} onChange={onChange} options={swatches(kind).map(c => ({ v: c, name: `RGB ${c}` }))} render={o => <i style={{ background: rgb(o.v) }} />} />
    <Pop label={t('Custom colour')} w={232} trigger={<button type="button" className="custom"><i style={{ background: rgb(value) }} />{t('Custom colour')}<ChevronDown size={14} /></button>}><HexColorPicker color={toHex(value)} onChange={h => onChange(fromHex(h))} /><label className="field">RGB<input className="input" value={s} onChange={e => type(e.target.value)} /></label></Pop></div>;
}
export function FileButton({ children, className, v, size, accept, onFile }: { children: ReactNode; className?: string; v?: ButtonProps['v']; size?: 's'; accept: string; onFile: (f: File) => void }) {
  const r = useRef<HTMLInputElement>(null);
  return <><Btn v={v} size={size} className={className} onClick={() => r.current!.click()}>{children}</Btn><input ref={r} type="file" hidden accept={accept} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} /></>;
}
/** Shortcuts for the page. They stay out of text fields, menus and dialogs. */
export function useKeys(map: Record<string, (e: KeyboardEvent) => void>) {
  const r = useRef(map); r.current = map;
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement, m = e.metaKey || e.ctrlKey, typing = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable, k = `${m ? 'mod+' : ''}${e.shiftKey && m ? 'shift+' : ''}${e.key.toLowerCase()}`;
      if (e.altKey || e.defaultPrevented) return;
      const over = document.querySelector('[role=dialog][data-state=open],[role=menu][data-state=open]');
      if (over && k !== 'mod+k') return;
      if (typing) { if (k === 'escape') { el.blur(); return; } if (!['mod+k', 'mod+s', 'mod+d'].includes(k)) return; }
      const h = r.current[k]; if (h) { e.preventDefault(); h(e); }
    };
    addEventListener('keydown', f); return () => removeEventListener('keydown', f);
  }, []);
}
export function useWidth(): number { const [w, setW] = useState(innerWidth); useEffect(() => { const f = () => setW(innerWidth); addEventListener('resize', f); return () => removeEventListener('resize', f); }, []); return w; }
export const NARROW = 900;
export const Spinner = () => <i className="spin" aria-hidden="true" />;

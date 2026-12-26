import { config } from './config';
import { fr } from './fr';

/** English text is its own key. Tests/node/canvas.test.cjs checks that every one of them has a French entry. */
export function t(text: string, values?: Record<string, string | number>): string {
  let s = config.language === 'fr' ? fr[text] ?? text : text;
  if (values) for (const [k, v] of Object.entries(values)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}
/** One form for one, another for the rest. */
export const n = (count: number, one: string, many: string, values: Record<string, string | number> = {}) => t(count === 1 ? one : many, { n: count.toLocaleString(config.language), ...values });
export const num = (v: number) => v.toLocaleString(config.language);

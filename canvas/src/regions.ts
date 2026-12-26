/* Region text is "Canada, Mexico" or "USA[VA MD], CAN[AB]". Beside state codes the server reads a name as a state first
   (Georgia), so the two kinds of token must not share a layer here. */
export type Place = { name: string } | { iso: string; code: string };
export const isState = (p: Place): p is { iso: string; code: string } => 'iso' in p;
export function readPlaces(data: string): Place[] {
  return data.split(/[,;\n]+/).flatMap((s): Place[] => {
    const m = /^\s*([A-Za-z0-9]{2,3})\s*\[([^\]]*)\]?\s*$/.exec(s);
    if (m) return m[2].split(/[\s|]+/).filter(Boolean).map(code => ({ iso: m[1].toUpperCase(), code: code.toUpperCase() }));
    return s.trim() ? [{ name: s.trim() }] : [];
  });
}
export function writePlaces(list: Place[]): string {
  const out: string[] = [], states = new Map<string, string[]>();
  for (const p of list) if (isState(p)) states.set(p.iso, [...states.get(p.iso) ?? [], p.code]); else out.push(p.name);
  return [...out, ...[...states].map(([iso, codes]) => `${iso}[${codes.join(' ')}]`)].join(', ');
}
export const samePlace = (a: Place, b: Place) => isState(a) ? isState(b) && a.iso === b.iso && a.code === b.code : !isState(b) && a.name.toLowerCase() === b.name.toLowerCase();
export const placeKey = (p: Place) => isState(p) ? `${p.iso}[${p.code}]` : p.name;
export function togglePlace(data: string, p: Place): string {
  const list = readPlaces(data);
  return writePlaces(list.some(x => samePlace(x, p)) ? list.filter(x => !samePlace(x, p)) : [...list, p]);
}
/** Whether a layer can take this place without mixing countries with states. */
export const accepts = (data: string, p: Place) => readPlaces(data).every(x => isState(x) === isState(p));

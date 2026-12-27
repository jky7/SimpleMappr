/* Reads the cells of an Excel workbook: a ZIP of XML files. Only values are read, never formulas or macros. */
const LIMIT = 40 * 1024 * 1024; // Unpacked. A small file can unpack to gigabytes.
export const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;

function unzip(b: Uint8Array): (name: string) => Promise<string | null> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), files = new Map<string, { at: number; size: number; method: number }>();
  let end = b.length - 22; while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Not a ZIP file');
  for (let i = v.getUint32(end + 16, true), left = v.getUint16(end + 10, true); left--;) {
    const n = v.getUint16(i + 28, true);
    files.set(new TextDecoder().decode(b.subarray(i + 46, i + 46 + n)), { at: v.getUint32(i + 42, true), size: v.getUint32(i + 20, true), method: v.getUint16(i + 10, true) });
    i += 46 + n + v.getUint16(i + 30, true) + v.getUint16(i + 32, true);
  }
  let total = 0;
  return async name => {
    const f = files.get(name); if (!f) return null;
    const from = f.at + 30 + v.getUint16(f.at + 26, true) + v.getUint16(f.at + 28, true), packed = new Blob([b.slice(from, from + f.size)]).stream();
    const reader = (f.method ? packed.pipeThrough(new DecompressionStream('deflate-raw')) : packed).getReader(), text = new TextDecoder(); let out = '';
    for (;;) {
      const { done, value } = await reader.read(); if (done) return out + text.decode();
      if ((total += value.length) > LIMIT) { void reader.cancel(); throw new Error('Too large'); }
      out += text.decode(value, { stream: true });
    }
  };
}
const all = (e: Document | Element, tag: string) => [...e.getElementsByTagNameNS('*', tag)];
const parse = (s: string) => new DOMParser().parseFromString(s, 'application/xml');
/** Text in runs, without the reading aids that Japanese cells carry. */
const words = (e: Element) => all(e, 't').filter(x => (x.parentNode as Element).localName !== 'rPh').map(x => x.textContent).join('');
const column = (ref: string) => [...ref.replace(/\d+$/, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** The first visible sheet that has anything in it, as the text a copy from the spreadsheet would give. Null when this is no workbook. */
export async function readWorkbook(b: Uint8Array): Promise<string | null> {
  const file = unzip(b), book = await file('xl/workbook.xml'), links = await file('xl/_rels/workbook.xml.rels'); if (!book || !links) return null;
  const target = new Map(all(parse(links), 'Relationship').map(r => [r.getAttribute('Id'), r.getAttribute('Target') ?? '']));
  const strings = all(parse(await file('xl/sharedStrings.xml') ?? '<sst/>'), 'si').map(words);
  const value = (c: Element) => {
    const type = c.getAttribute('t'), v = all(c, 'v')[0]?.textContent ?? '';
    if (type === 's') return strings[Number(v)] ?? '';
    if (type === 'inlineStr') return words(c);
    return v && (!type || type === 'n') ? String(Number(v)) : v; // Excel writes 52.87 as 52.869999999999997.
  };
  for (const s of all(parse(book), 'sheet')) {
    if ((s.getAttribute('state') ?? 'visible') !== 'visible') continue;
    const id = [...s.attributes].find(a => a.localName === 'id' && a.prefix)?.value, to = target.get(id ?? '') ?? '';
    const xml = await file(to.startsWith('/') ? to.slice(1) : `xl/${to}`); if (!xml) continue;
    const rows = all(parse(xml), 'row').map(r => { const out: string[] = []; for (const c of all(r, 'c')) { const ref = c.getAttribute('r'); out[ref ? column(ref) : out.length] = value(c).replace(/\s+/g, ' ').trim(); } return Array.from(out, x => x ?? ''); }).filter(r => r.some(Boolean));
    if (!rows.length) continue;
    // Whole lines in the first column are CSV that a spreadsheet did not split, or pairs.
    if (rows.every(r => !r.slice(1).some(Boolean))) return rows.map(r => r[0]).join('\n');
    const first = Math.min(...rows.map(r => r.findIndex(Boolean)));
    // An empty first cell is quoted, so that trimming the text cannot move the headings.
    return rows.map(r => r.slice(first).map((x, i) => x.includes('"') || !x && !i ? `"${x.replaceAll('"', '""')}"` : x).join('\t')).join('\n');
  }
  return '';
}

/* Records the printed size in a downloaded file, so it lands in Word, InDesign or Illustrator at the size that was
   chosen. Only size fields change: the picture data stays byte for byte what the server drew. */
const crcTable = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = (b: Uint8Array) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const join = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

function png(b: Uint8Array, perMetre: number): Uint8Array {
  const chunk = new Uint8Array(21), v = view(chunk);
  v.setUint32(0, 9); chunk.set([112, 72, 89, 115], 4); v.setUint32(8, perMetre); v.setUint32(12, perMetre); chunk[16] = 1; v.setUint32(17, crc(chunk.subarray(4, 17)));
  const keep: Uint8Array[] = [b.subarray(0, 8)], d = view(b);
  for (let i = 8; i + 12 <= b.length;) {
    const n = d.getUint32(i), type = String.fromCharCode(...b.subarray(i + 4, i + 8));
    if (type !== 'pHYs') keep.push(b.subarray(i, i + 12 + n));
    if (type === 'IHDR') keep.push(chunk);
    i += 12 + n;
  }
  return join(...keep);
}
function jpeg(b: Uint8Array, dotsPerInch: number): Uint8Array {
  if (b[2] !== 0xff || b[3] !== 0xe0 || String.fromCharCode(...b.subarray(6, 10)) !== 'JFIF') return b;
  const out = b.slice(), v = view(out); out[13] = 1; v.setUint16(14, dotsPerInch); v.setUint16(16, dotsPerInch); return out;
}
function tiff(b: Uint8Array, dotsPerInch: number): Uint8Array {
  const little = b[0] === 0x49, out = b.slice(), v = view(out);
  if (v.getUint16(2, little) !== 42) return b;
  const start = v.getUint32(4, little), n = v.getUint16(start, little);
  for (let i = 0; i < n; i++) {
    const at = start + 2 + 12 * i, tag = v.getUint16(at, little);
    if (tag === 282 || tag === 283) { const o = v.getUint32(at + 8, little); v.setUint32(o, Math.round(dotsPerInch * 100), little); v.setUint32(o + 4, 100, little); }
    if (tag === 296) v.setUint16(at + 8, 2, little);
  }
  return out;
}
/** `width` and `height` are the file's own pixels, `mm` its printed width. */
export async function withPrintedSize(blob: Blob, type: string, width: number, height: number, mm: number): Promise<Blob> {
  if (!['png', 'pnga', 'jpg', 'tif', 'svg'].includes(type)) return blob;
  if (type === 'svg') {
    const s = await blob.text(), h = mm * height / width;
    return new Blob([s.replace(/(<svg\b[^>]*?)\swidth="[\d.]+"\sheight="[\d.]+"/, `$1 width="${mm.toFixed(2)}mm" height="${h.toFixed(2)}mm"`)], { type: blob.type });
  }
  const b = new Uint8Array(await blob.arrayBuffer()), density = width / (mm / 25.4);
  const out = type === 'jpg' ? jpeg(b, Math.round(density)) : type === 'tif' ? tiff(b, density) : png(b, Math.round(width / (mm / 1000)));
  return new Blob([out as Uint8Array<ArrayBuffer>], { type: blob.type });
}

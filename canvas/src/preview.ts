export type Rendered = {
  mapOutputImage: string; size: [number, number]; rendered_bbox: string; rendered_rotation: number | string; rendered_projection: string;
  rendered_origin: string | number | false | null; legend_url: string | null; scalebar_url: string | null; bad_points: string; bad_drawings: string;
  relief_source?: unknown; detailed_pending?: boolean; mime?: string;
};
/** Native device-pixel scale for interactive previews (1 on 1x screens; capped to <=2 and <=8.5 MP). */
export function previewScale(w: number, h: number, dpr = typeof window !== 'undefined' ? Number(window.devicePixelRatio) || 1 : 1): number {
  if (!Number.isFinite(dpr) || dpr <= 1.01) return 1;
  const cap = Math.min(2, dpr, 5000 / Math.max(1, w), 5000 / Math.max(1, h), Math.sqrt(8500000 / Math.max(1, w * h)));
  const scale = Math.floor(cap * 100) / 100;
  return scale > 1.01 ? scale : 1;
}


export function previewBody(form: URLSearchParams, fast = false, scale = previewScale(Number(form.get('width')) || 900, Number(form.get('height')) || 450)) {
  const body = new URLSearchParams(form);
  body.set('inline_preview', '1');
  if (fast) body.set('prefer_fast_relief', '1');
  if (scale > 1.01) body.set('preview_scale', scale.toFixed(2));
  return body;
}

export function decodePreview(buf: ArrayBuffer, inline: boolean): Rendered {
  const decoder = new TextDecoder();
  if (!inline) return JSON.parse(decoder.decode(buf));
  const len = new DataView(buf).getUint32(0, false);
  if (4 + len >= buf.byteLength) throw new Error('Incomplete preview');
  const meta: Rendered = JSON.parse(decoder.decode(new Uint8Array(buf, 4, len)));
  if (!Array.isArray(meta.size)) throw new Error('Invalid preview');
  meta.mapOutputImage = URL.createObjectURL(new Blob([new Uint8Array(buf, 4 + len)], { type: meta.mime || 'image/png' }));
  return meta;
}

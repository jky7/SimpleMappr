export type Projection = { key: string; name: string; proj: string; extent: [number, number, number, number] | null };
export type Config = {
  base: string; baseUrl: string; csrfToken: string; storageScope: string; migrateLegacyStorage: boolean;
  locale: string; language: string; locales: { locale: string; native: string }[];
  user: string | null; administrator: boolean; loginEnabled: boolean;
  maxLayers: number; layers: Record<string, string>; labels: Record<string, string>; projections: Projection[]; ecology: boolean;
};
const element = typeof document === 'undefined' ? null : document.getElementById('canvas-config');
export const config: Config = JSON.parse(element?.textContent || '{"base":"","baseUrl":"","locale":"en_US","language":"en","locales":[],"maxLayers":10,"layers":{},"labels":{},"projections":[],"user":null}');
/** Optional datasets are not installed everywhere, so a layer is offered only when the server has it. */
export const hasLayer = (key: string) => key in config.layers || key in config.labels;

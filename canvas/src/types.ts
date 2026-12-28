export type PointLayer = { id: string; title: string; data: string; shape: string; size: number; color: string; shadow: boolean };
export type AreaLayer = { id: string; title: string; data: string; color: string; border: boolean; hatch: boolean };
export type Kind = 'points' | 'regions' | 'wkt';
export type Tool = 'move' | 'point' | 'region' | 'draw' | 'crop';
export type Embed = { border: boolean; legend: boolean; scalebar: boolean; scalelinethickness: boolean };

/** Everything that decides how a map looks. It converts to and from the app's schema version 1 document (document.ts). */
export type Doc = {
  title: string;
  points: PointLayer[]; regions: AreaLayer[]; wkt: AreaLayer[];
  /** Map layers, label layers and `grid`, by server key. */
  on: Record<string, boolean>;
  gridspace: string; hideGridLabels: boolean; thickness: number;
  projection: string; origin: string;
  width: number; height: number; rotation: number;
  /** When set, this snapshot is displayed in Beta full screen; holds the underlying figure size kept in shared storage. */
  full?: { width: number; height: number };
  /** Which document this is a version of. New, Open and a page load start another. Never saved. */
  line?: number;
  /** The view: bounds, and the projection and origin they are measured in. The three always travel together. */
  bbox: string; bboxProjection: string; bboxOrigin: string;
  /** The view before a run of angle or size changes. Each one starts from it, so they do not add up. Moving the map ends the run. */
  start?: { view: Pick<Doc, 'bbox' | 'bboxProjection' | 'bboxOrigin'>; size: string };
  /** "x0,y0,x1,y1" in map pixels, applied to downloads only. */
  crop: string;
  embed: Embed; factor: number; filetype: string;
};
/** One non-empty line of coordinates, as the server reads it. */
export type Row = { line: number; raw: string; lat?: number; lon?: number; error?: 'pair' | 'number' | 'range' };

# Editor build and behaviour

The Docker image builds the frontend in a pinned Node 26.12.0 stage, so the host doesn't need Node. The PHP image ships only the generated assets.

```sh
docker compose up --build -d --wait
docker compose exec app vendor/bin/phpunit -c Tests/phpunit.modern.xml
docker compose exec app Tests/smoke/check-http
```

To work on the frontend directly (Node 26.12.0):

```sh
npm ci
npm run check:types
npm run build
npm test
npm run check:build
npm audit --omit=dev
```

The build writes `public/build/manifest.json` with content-hashed JS, CSS, images and license notices. PHP serves those paths in every environment and never writes assets. A missing manifest gives an explicit "rebuild" error.

## The two editors

`/` is the classic jQuery editor. `/beta` (`Session::BETA`) is the newer React one, called the canvas editor in the code. It is unlisted: nothing on the site links to it, it is `noindex`, and people get there only with the address. It links back to the classic editor, and signing in or out there returns there. The new editor marks those requests with `editor=beta` (`Session::startedIn()`), because a visitor who once opened `/beta` must not be sent there from the classic editor.

They are two interfaces to the same application: both share the renderer, the map document, browser storage and undo timeline, and the core frontend modules in `canvas/src/` (bundled into `MapCore` for the classic editor), so the same settings produce the same picture, pixel for pixel, on screen and in downloads. `Tests/browser/canvas.mjs` compares both. What keeps them equal:

- Neither editor draws the map itself. Both request single-round-trip previews (`inline_preview=1`, plus `prefer_fast_relief=1` on relief layers for progressive close-zoom terrain) from `POST /application.json` and download from the same routes. Vector maps stream as lossless PNG, while interactive relief previews encode via `/usr/local/bin/simplemappr-encode-preview` to 4:4:4 JPEG (no chroma subsampling) for smaller transfers without coastline blur; all downloads stay lossless. While you drag or zoom, both move the last picture with a bounded in-memory cache of recent server pictures for the same map style behind it (up to 12 frames within 24 megapixels, always keeping one) plus an optional off-screen surroundings backdrop when idle, then swap cleanly to the single settled server picture once loaded. On displays with `devicePixelRatio > 1`, both editors send `preview_scale` (capped to 2× and 4 MP) so previews render at native device pixels while keeping logical CSS sizes and identical output at `1×`.
- `mapForm` in `canvas/src/document.ts` builds the canvas editor's request. The server draws layers in the order it receives them, so they are sent in the order of `shapefiles.yml`: layers, labels, then `grid`. Coordinates and drawings use CRLF line ends, as a classic form does.
- An angle (central longitude) is converted by the server, and each conversion zooms out a little. Both editors therefore send every new angle from the view the first change started from (`Doc.start` in `store.ts`; `angleStart` in `simplemappr.js`), and the canvas editor's reset button puts that view back.
- `download_factor` defaults to 3× in both editors and changes relative line and symbol size in every format, SVG included. Both clamp the requested factor to the server's pixel budget (`allowed()`), send `print_width` (mm) for Word exports, and stamp printed dimensions onto PNG, JPEG, TIFF and SVG downloads via `filemeta.ts` without modifying pixels.
- `public/images/basemap.png` and `basemap-scalebar.png` are what the classic editor shows before its first request. They must be the server's own drawing of an empty map. Replace them when the default map, its font or its data changes.

### Shared core and canvas source

`canvas/src/` is TypeScript and React, bundled by esbuild into `canvas.<hash>.js` for `/beta`, with its shared non-React modules also bundled via `canvas/src/classic.ts` (`MapCore`) into `editor.<hash>.js` for `/`. esbuild only strips types, so run `npm run check:types` too.

| File | Holds |
| --- | --- |
| `classic.ts` | Entry point exposing shared core modules (`MapCore`) to `simplemappr.js` |
| `preview.ts` | Single-round-trip preview encoding/decoding and `previewScale` (shared) |
| `pictures.ts` | Ground-to-pixel mapping, viewport transforms (`transformed`, `panned`, `zoomed`), recent-frame cache and surroundings math (shared) |
| `shared.ts` | Wheel zoom steps/scale, automatic text decoding, group merging and full-window sizing (shared) |
| `document.ts` | The document, its defaults, export size checks (`allowed`, `pxToMm`), and preview/download requests |
| `store.ts`, `persist.ts` | State, viewport/edit undo, and the browser copy and timeline shared with the classic editor |
| `render.ts`, `stage.tsx`, `geo.ts` | Requesting pictures; showing, dragging and zooming them; projection conversions and screen-to-map coordinates |
| `colors.ts` | The distinct colours new layers get (shared), and the colour picker's swatches |
| `coords.ts`, `regions.ts` | Reading coordinates (shared) and places the way PHP does |
| `panel.tsx`, `table.tsx`, `export.tsx`, `dialogs.tsx`, `palette.tsx` | The canvas interface |
| `filemeta.ts` | Writes the printed size into PNG, JPEG, TIFF and SVG files (shared). Pixels are not touched. |
| `theme.ts` | Light or dark interface: the system's choice until someone picks the other |
| `i18n.ts`, `fr.ts` | English strings are the keys; `fr.ts` has the French |

- `coords.ts` is a port of `Utility::makeCoordinates`, so both editors can flag invalid coordinate rows before the server does. Change both together. PHPUnit and the Node tests read the same `Tests/fixtures/coordinates.json`.
- `regions.ts` only splits the list. `src/PlaceNames.php` decides which places a name shades, for both editors.
- Printed sizes assume 900 px is 174 mm. Text and symbols keep their size when the figure size changes.
- Full screen is per-editor UI state: Beta follows the window dimensions (`windowSize()`, capped at 5000 × 4000 px) while keeping the map's underlying figure size in the shared browser copy (`simplemappr.canvas.screen` remembers the figure size that should re-enter full screen when returning to `/beta`), so switching from Beta full screen to Classic opens Classic in its normal tabbed layout with Settings visible instead of overflowing. Explicit printed figure sizes (Standard, One column, Full page, Slide, custom mm) and maps opened from a file or My Maps keep their own size in both editors. Classic's own expand toggle (`#mapToolsCollapse`) fits to `#mapWrapper`'s inner dimensions without clipping `#actionsBar`, and Classic's `New` button resets size and restores `#mapTools`.
- Beta's Width and Height fields apply together, on Enter or once both are left (`SizeFields` in `stage.tsx`), so the map isn't redrawn between them.
- Outside full screen, the handle just outside the map's bottom-right corner resizes it: dragging draws an outline, and letting go sets the size in whole millimetres. Arrow keys work on the handle too. The size is part of the map document, so it's kept in the browser copy, settings files and My Maps, and `New map` goes back to 900 × 450.
- The map's place never depends on the sidebar. A wider sidebar slides over it, and only the controls make way.
- Word gets its size from `print_width` (mm), sent by both editors and limited to the page margins. PowerPoint fits the slide.
- `persist.ts` writes the browser copy and shared 20-step undo/redo timeline (`editor-storage.js` `timeline()`/`saveTimeline()`) only after a change made in that tab, so an idle tab can't overwrite newer work. It pads each kind of layer to three rows with default colours, because the classic editor reads its empty rows from there.
- Colours in `canvas.css` are written once as `light-dark(light, dark)`. The map, its legend and scale bar and what is drawn over it stay light in both, because they show the printed figure. Layer symbols sit on a light tile, since they can be black.
- A new layer takes the next free colour of its kind from `colors.ts` (points, shaded regions and drawings have ten each) in both editors, including on import. Colours are map settings, so an existing map never changes.
- The small pictures in `public/images/canvas/` were drawn by the server.

## Dependencies

- jQuery 3.7.1 and jQuery UI 1.14.2 are exact npm dependencies. Only the UI modules the editor uses are bundled.
- The canvas editor uses React, Radix UI, zustand, cmdk, lucide, sonner, react-colorful and proj4, all exact npm versions. The build adds the license of every package it bundles to the notices file.
- Jcrop 0.9.12, ColorPicker and Tiny Circleslider are vendored. Their hashes and license headers are in the manifest. npm audit doesn't cover them, so treat them as maintenance debt.
- Inter is the only font. Its Latin subsets come from `@fontsource-variable/inter` via `public/stylesheets/raw/fonts.css`, so a new language needs its subset added there.

## Map document and browser storage

`map-document.js` mirrors `SavedMapDocument` (schema version 1):

- Point, WKT and region groups stay independent.
- `bbox_map`, `projection_map` and `origin_map` travel together. An origin of zero is valid.
- Layer names are case-sensitive, and explicit `false` flags are kept.
- An empty PHP dictionary may arrive as `[]` and is accepted. Any other array in place of a dictionary is rejected.

`editor-storage.js` keeps the current input, undo history and crop state per owner or guest:

- It never stores CSRF tokens, passwords, sessions or download fields.
- Only a signed-in owner can migrate old unscoped `do-*`/`undo-*` history. Guests never adopt it.
- When storage is full, the oldest undo entries are dropped first. If storage is unavailable, state is kept in memory.

## Saving to My Maps

A person's map titles are unique, ignoring case and accents. `POST /usermap` never replaces a map silently:

- `save[mid]` is the map open in the editor. While its title is unchanged, the save updates it in place and its share link shows the new version. This is also how to change a title's capitals.
- Any other save creates a new map: a new title, no `save[mid]`, or a map that has since been deleted.
- If another map has the title, the server answers 409 and saves nothing. Both editors then ask "Replace the saved map?" and send `save[replace]=1` only after a yes. The replaced map keeps its id and share link.
- Settings files imported in My Maps always create a map, so a title already in use is refused.

`save[mid]` and `save[replace]` are request fields, never part of the map document.

An editor must never decide which map is open from its title, because two documents can share one. Both editors forget the open map on New, on opening a settings file and on undo past any of those, and ignore a save's answer if another document was started meanwhile:

- Classic keeps it in memory (`vars.openedMap`, `vars.documentStart`), so it asks once after a page reload.
- Beta marks each document with `line` (`store.ts`) and remembers the open map across reloads only while the browser copy is exactly the one it wrote (`copyMark` in `persist.ts`). Work in the classic editor changes that copy, so Beta then asks once.

## Importing

Both editors accept CSV, TSV, WKT, GeoJSON, KML, GeoRSS or a settings file without saving anything. Files are limited to 5 MiB (2 MB for settings) and the browser's MIME type is ignored. Under automatic text decoding (the default in both editors; Classic also keeps explicit encoding options), UTF-16 BOM, UTF-8 and Windows-1252 spreadsheets are decoded and parsed locally when tabular, and structured formats upload to `POST /import`. Imported point and drawing groups merge into matching layer titles with distinct default colours for new groups, while settings files replace the document only after a valid response. The My Maps importer is separate and saves the map privately. Server-side rules are in [import-export.md](import-export.md).

The canvas editor links to a starter spreadsheet, `public/files/template.csv`, next to its import buttons. Its `notes` column holds the rules for the reader and is not imported, because only the name and coordinate columns are read. It can be saved as CSV or `.xlsx`: `canvas/src/xlsx.ts` reads the first visible sheet with data in the browser, unpacks at most 40 MiB, and hands it on as pasted cells. `POST /import` and the classic editor do not read `.xlsx`.

## Standalone pages

Every page except the editor extends `views/base.html`, which provides the small `pages.css` bundle and the simple header. Keep layout in that stylesheet and use the `.page`/`.card` structure; `TemplateTest` fails inline styles or a missing stylesheet.

About, API, Feedback and Help are tab fragments loaded by XHR. Opening one directly redirects to `/?locale=…#tabs=NAME`.

## Map interaction

**Requests**: a new preview cancels the previous one, and stale responses are ignored. Errors keep the input and release the loading state. Exports use same-origin fetch with CSRF and a 90-second deadline, and a failed export can be retried.

**Keyboard**: Tab follows normal order. Enter previews from a single-line field and adds a newline in a textarea. Map shortcuts work while the preview has focus and never intercept editing controls or open dialogs.

**Drag to pan** (mouse or pen):
- The image slides at once; on release one render is sent with the updated absolute `bbox_map` (computed via `MapCore.transformed`, matching `/beta`).
- During drags and wheel zooms, both editors reuse decoded server previews behind the moving image until the new preview loads (up to 12 previous frames within 24 megapixels, always allowing one, plus any idle surroundings frame). A changed map style or size starts a fresh cache.
- Movement under 4 px counts as a click, so double-click zoom still works. Escape cancels.
- Touch and the zoom, crop and query tools never pan in Classic.
- Dragging again before the render arrives adds to the pending offset. The next drag or wheel zoom can start anywhere in the map frame, including parts still waiting for a picture.
- A failed render snaps the image back.

**Rotate**: in Classic, drag the curved arrow on the ring around the pan arrows, or focus it and press Left or Right. It moves in 5° steps. `turnHandle` keeps the arrow lying along the ring.

**Wheel to zoom**:
- Both editors use `wheelSteps`/`wheelScale` (`1.4×` per notch, continuous for fractional trackpad/pinch deltas, clamped to `1.4⁶` ≈ `7.5×` per gesture) around the pointer.
- One render is sent 110 ms after the wheel stops, with the updated absolute `bbox_map`.
- Line-mode events count one notch each, page-mode events count three, and Ctrl+wheel pinch uses finer units. See `wheelSteps()` in `canvas/src/shared.ts` for browser quirks.

Pan and zoom share one pending view, so mixing them never jumps. The arrows, zoom buttons and double-click clear it.

**Narrow screens**: the toolbar wraps, settings move below the map, and the map scrolls inside its frame at full size so crop coordinates stay correct.

## What's new box

Signed-in users of the classic editor see a short list of recent changes once, with a button that opens What's new on the About tab. To announce a release, add its entry to `views/about.html`, then update the list and `data-release` (the entry's date) on `#whats-new` in `views/main.html`, with `en_US` and `fr_FR` strings. The seen release is kept in `localStorage` for each account, so it is once per browser. When the browser blocks storage the box is skipped. To stop announcing, remove the box.

## Tests

`npm test` (DOM tests) covers document migration, owner/guest storage isolation, raw rows, saved-map loading, cancellation, stale responses, failed images and uploads, keyboard defaults and download limits. Native tests check that disabled layers render the same as omitted ones. Real browser interaction and accessibility are covered by `scripts/check-browser` ([development.md](development.md#release-checks)).

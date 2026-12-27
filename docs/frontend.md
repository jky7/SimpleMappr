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

They share the renderer, the map document and the browser storage, so the same settings must give the same picture, pixel for pixel, on screen and in downloads. `Tests/browser/canvas.mjs` compares both. What keeps them equal:

- The canvas editor never draws the map itself. It shows the server's picture from `POST /application.json` and downloads from the same routes as the classic editor. While you drag or zoom it moves the last picture, then replaces it.
- `mapForm` in `canvas/src/document.ts` builds the request. The server draws layers in the order it receives them, so they are sent in the order of `shapefiles.yml`: layers, labels, then `grid`. Coordinates and drawings use CRLF line ends, as a classic form does.
- An angle (central longitude) is converted by the server, as in the classic editor, and each conversion zooms out a little. The canvas editor therefore sends every new angle with the view the first change started from (`Doc.start` in `store.ts`), and its reset button puts that view back.
- `download_factor` changes relative line and symbol size in every format, SVG included. Never force it.
- `public/images/basemap.png` and `basemap-scalebar.png` are what the classic editor shows before its first request. They must be the server's own drawing of an empty map. Replace them when the default map, its font or its data changes.

### Canvas source

`canvas/src/` is TypeScript and React, bundled by esbuild into one file. esbuild only strips types, so run `npm run check:types` too.

| File | Holds |
| --- | --- |
| `document.ts` | The document, its defaults, and the preview and download requests |
| `store.ts`, `persist.ts` | State, undo, and the browser copy shared with the classic editor |
| `render.ts`, `stage.tsx`, `geo.ts` | Requesting pictures; showing, dragging and zooming them; screen to map coordinates |
| `colors.ts` | The colours new layers get, and the colour picker's swatches |
| `coords.ts`, `regions.ts` | Reading coordinates and places the way PHP does |
| `panel.tsx`, `table.tsx`, `export.tsx`, `dialogs.tsx`, `palette.tsx` | The interface |
| `filemeta.ts` | Writes the printed size into PNG, JPEG, TIFF and SVG files. Pixels are not touched. |
| `theme.ts` | Light or dark interface: the system's choice until someone picks the other |
| `i18n.ts`, `fr.ts` | English strings are the keys; `fr.ts` has the French |

- `coords.ts` is a port of `Utility::makeCoordinates`, so the table can mark a problem before the server does. Change both together. PHPUnit and the Node tests read the same `Tests/fixtures/coordinates.json`.
- `regions.ts` only splits the list. `src/PlaceNames.php` decides which places a name shades, for both editors.
- Printed sizes assume 900 px is 174 mm. Text and symbols keep their size when the figure size changes.
- Full screen is an ordinary map size: the size of the window, followed when the window changes. It is saved as plain width and height, and `simplemappr.canvas.screen` in the browser remembers that the working copy should follow. A map opened from a file or My Maps keeps its own size.
- The map's place never depends on the sidebar. A wider sidebar slides over it, and only the controls make way.
- Word gets its size from `print_width` (mm), which only the canvas editor sends, limited to the page margins. PowerPoint fits the slide.
- `persist.ts` writes the browser copy only after a change made in that tab, so an idle tab can't overwrite newer work. It pads each kind of layer to three rows with default colours, because the classic editor reads its empty rows from there.
- Colours in `canvas.css` are written once as `light-dark(light, dark)`. The map, its legend and scale bar and what is drawn over it stay light in both, because they show the printed figure. Layer symbols sit on a light tile, since they can be black.
- A new layer takes the next free colour of its kind from `colors.ts` (points, shaded regions and drawings have ten each), also when it comes from a file. The classic editor keeps its fixed black and grey. Colours are map settings, so an existing map never changes.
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

## Importing

The editor's importer (`POST /import`) loads CSV, TSV, WKT, GeoJSON, KML, GeoRSS or a settings file into the editor without saving anything. Files are limited to 5 MiB (2 MB for settings) and the browser's MIME type is ignored. Current input is replaced only after a valid response. The My Maps importer is separate and saves the map privately. Server-side rules are in [import-export.md](import-export.md).

The canvas editor links to a starter spreadsheet, `public/files/template.csv`, next to its import buttons. Its `notes` column holds the rules for the reader and is not imported, because only the name and coordinate columns are read. It can be saved as CSV or `.xlsx`: `canvas/src/xlsx.ts` reads the first visible sheet with data in the browser, unpacks at most 40 MiB, and hands it on as pasted cells. `POST /import` and the classic editor do not read `.xlsx`.

## Standalone pages

Every page except the editor extends `views/base.html`, which provides the small `pages.css` bundle and the simple header. Keep layout in that stylesheet and use the `.page`/`.card` structure; `TemplateTest` fails inline styles or a missing stylesheet.

About, API, Feedback and Help are tab fragments loaded by XHR. Opening one directly redirects to `/?locale=…#tabs=NAME`.

## Map interaction

**Requests**: a new preview cancels the previous one, and stale responses are ignored. Errors keep the input and release the loading state. Exports use same-origin fetch with CSRF and a 90-second deadline, and a failed export can be retried.

**Keyboard**: Tab follows normal order. Enter previews from a single-line field and adds a newline in a textarea. Map shortcuts work while the preview has focus and never intercept editing controls or open dialogs.

**Drag to pan** (mouse or pen):
- The image slides at once; on release one render is sent with `pan=dx,dy` in image pixels.
- Movement under 4 px counts as a click, so double-click zoom still works. Escape cancels.
- Touch and the zoom, crop and query tools never pan.
- Dragging again before the render arrives adds to the pending offset.
- A failed render snaps the image back.

**Wheel to zoom**:
- Each notch zooms 1.4× around the pointer, up to 1.4⁶ (~7.5×) per gesture.
- One render is sent 300 ms after the wheel stops, as `view_rect`: the part of the last rendered image that should fill the map.
- Pixel-mode deltas are rounded to whole 100-unit notches. Line-mode events count one notch each. Ctrl+wheel pinch keeps its raw units. See the comments near `deltaMode` in `simplemappr.js` for browser quirks.

Pan and zoom share one pending view, so mixing them never jumps. The server rejects `view_rect` combined with `pan` or a selection. The arrows, zoom buttons and double-click clear it.

**Narrow screens**: the toolbar wraps, settings move below the map, and the map scrolls inside its frame at full size so crop coordinates stay correct.

## Tests

`npm test` (DOM tests) covers document migration, owner/guest storage isolation, raw rows, saved-map loading, cancellation, stale responses, failed images and uploads, keyboard defaults and download limits. Native tests check that disabled layers render the same as omitted ones. Real browser interaction and accessibility are covered by `scripts/check-browser` ([development.md](development.md#release-checks)).

# SimpleMappr development

Rules and gotchas for working on this repo. Explanations live in `docs/`: [development](docs/development.md), [install and run](docs/private-deployment.md), [backup and restore](docs/backup-restore.md), [editor](docs/frontend.md), [import/export](docs/import-export.md), [social sign-in](docs/social-login.md), [third-party data](docs/third-party.md), [feature verification](docs/feature-verification.md). Update the matching doc when you change behaviour.

## Runtime

Use Docker for PHP and MapScript; the host needs neither. Checks:

```sh
docker compose exec app scripts/check-runtime
docker compose exec app Tests/smoke/check-http
docker compose exec app vendor/bin/phpunit -c Tests/phpunit.modern.xml
docker compose exec app scripts/bootstrap-assets --check
curl --fail http://127.0.0.1:8080/_runtime
```

- Debian Apache prefork, mod_php 8.4, PHP CLI 8.4 and `php-mapscript-ng` come from one dated snapshot. MapServer alone comes from its `trixie-backports`, because trixie's 8.4 has open CVEs; Debian's security team doesn't cover backports, so check for a newer MapServer at every update. Never install MapScript built for another PHP ABI. Update the base digest and snapshot together and keep `/usr/local/share/simplemappr-packages.tsv` in the image.
- Load map text with `msLoadMapFromString($text, $basePath, null)`; `new mapObj($filename)` loads a file.
- `scripts/check-runtime` and `/_runtime` must not load Composer or application classes.
- Apache serves only the restricted front controller root, `/_runtime` and allowlisted `/_checks/` files. Never publish the checkout root.
- Never rerun `configure-local-owner` over an existing `.env`.
- Check out and build with umask `022`. A `077` checkout leaves PHP unreadable to Apache while native health still passes. Keep credentials mode 0600 separately.
- `opcache.validate_timestamps=0`: code changes need a restart.

## Deploying

- Deploy with `scripts/deploy`, never by editing `SIMPLEMAPPR_IMAGE`. `Tests/operations/test_deploy.py` covers swap order, template retirement and rollback with a fake docker.
- Verify startup as `www-data` before replacing the app, then check the real HTTP login page after.
- Twig templates are cached in the persistent `public/tmp` volume with reload off. When templates change, retire only verified compiled Twig directories and keep preview images. Fresh-container tests don't cover an existing cache, so confirm new controls on the hosted page.
- Don't raise `MaxRequestWorkers` (`docker/apache-tuning.conf`) without measuring per-worker memory on the full-map profile.

## Map data

- `Tests/fixtures/manifest.json` is the only `minimal-vector-v1` inventory and holds every member hash. Keep the physical and nested cultural paths compatible with `config/shapefiles.yml.sample`.
- `assets-init` is the only writer of `map-data`; the app mounts it read-only. Missing optional datasets must stay explicit, never silently absent.
- `AssetInstaller` streams ZIP members (or one bounded raw file), verifies hashes and publishes atomically. Raw-file manifests need identical source and component hashes and byte counts.
- Never modify installed imagery or checksummed DBFs. Use VRTs instead: `hyp-greyscale.vrt`, `blue-marble.vrt`, `hotspots-2016.vrt`, and an OGR SQL view for WFS `mappr_id`. In `assets-init` (`scripts/bootstrap-assets`), `SpatialIndexes` builds external `.qix` spatial index sidecars for installed shapefiles and `AssetInstaller::pruneRetiredOverviews` removes any obsolete `.tif.ovr`, `.bilin.vrt` or `.ovr.tif` overview sidecars without touching the source files.
- Recreate the managed `assets-init` service when switching profiles; a one-off install doesn't update the provenance that backup checks.
- `DatasetCredits` owns license notices and `/data-credits`. Ecological credits are mandatory and scaled, independent of legend and watermark. `GeometryExport` contains only user geometry.
- Layer keys `relief`, `reliefalt`, `reliefgrey` and `reliefgreyalt` are stable. Blue Marble is retired: `SavedMapDocument` drops `blueMarble` on load. Its manifest and rendering helpers, including the Landsat detail path, remain only for provenance.

## Rendering

- `Mappr::visibleBackgroundLayers` skips global backgrounds hidden by a later opaque one. Keep the document's selections and derive `renderLayers` after the priority sort; only that list reaches native layers, Lambert wrapping, detailed tiles and credits. Transparent or regional layers never hide others. When `countries` is selected, `renderLayers` also omits `base` so coastlines are not double-stroked. WMS keeps the full catalog in capabilities and prunes only GetMap lists, in client order. Run `CoveredBackgroundTest`'s optional cases with full-map and detailed relief on.
- Basemap `dynamic_width` layers (`base`, `countries`, `stateprovinces`) smoothly taper down on zoomed-out views (`1.0×` at ≤3 km/logical px down to `0.62×` at ≥45 km/logical px, floor `0.35` scaled) so dense 1:10m coastlines stay crisp while keeping the `border_thickness` slider proportional across zooms.
- Interactive raster previews accept `preview_scale` (1–2, capped to 5000 px / 4 MP so HiDPI full-screen views stay within `BasemapCache::MAX_PIXELS`) to render at native device pixels (`defresolution=72`, `resolution=72*scale`) without browser upscaling blur, while returning logical `size`, unscaled `1×` legends/scalebars, and ignoring `preview_scale` on downloads. `RenderCache` normalizes `preview_scale ≤ 1` out of the key so `1×` previews share the default cache.
- Interactive `output=png` previews with a continuous-tone relief background (`relief`, `reliefalt`, `reliefgrey`, `reliefgreyalt`) use the compiled streaming C helper `/usr/local/bin/simplemappr-encode-preview` (`tools/encode-preview.c`, opt-in from `Application::respond()`) to emit baseline 4:4:4 JPEG (`quality=92`, no chroma subsampling so 1 px coastlines/borders stay crisp, ~5–6× smaller than PNG, skipping slow PNG zlib compression and redundant basemap re-blits when no overlays are active). Vector-only previews, `pnga`, and all downloads/exports/OGC services remain 100% lossless.
- The C helpers in `tools/` are optional: `SIMPLEMAPPR_NATIVE_HELPERS=0` (build arg, or `.env` for Compose) leaves them out of the image. Every helper needs a PHP or MapServer fallback chosen by whether its binary exists. See [C helpers](docs/development.md#c-helpers).
- `RenderCache` stores preview bytes only (512 MiB, 7 days), and `Application::respond` is its only reader; standard JSON hits go through `TemporaryImage`, while `inline_preview=1` (used by both editors) returns length-prefixed JSON metadata + raw image bytes (`application/vnd.simplemappr.preview`, `Cache-Control: no-store, private`) in a single round trip with no temp files. Anything new that affects a preview render must be in the request object or `RenderCache::version()`. `file_name`, `download_token`, `inline_preview` and `prefer_fast_relief` stay out of the key.
- Progressive hi-res & prefetch: both editors send `prefer_fast_relief=1` on relief previews so cold ≤200 km transitions paint the crisp overview immediately (`detailed_pending: true`, never cached in `RenderCache` or `BasemapCache`) and immediately follow up for the full NASA GIBS render; warm tiles render full hi-res on pass 1. After a completed hi-res render, `Application::respond` triggers a detached low-priority 1-tile ring prefetch (`scripts/prefetch-detailed-relief`, lock-protected, `SIMPLEMAPPR_RELIEF_PREFETCH=0` disables) so nearby pans hit warm tiles.
- `BasemapCache` stores rendered non-label basemap layers (1:1 lossless RGB PNG + `.pgw` worldfile + detailed-relief metadata, 512 MiB, 7 days) under `/var/cache/simplemappr-render/basemaps` keyed on `RenderCache::version()` and post-`_reproject()` viewport/layers/scale. It is opt-in via `set_basemapCache()` on HTTP entry points (`Application::respond`, `Router.php`) so unit tests inspecting internal MapScript layers stay isolated, skips `svg`/`pnga`/rotated/>5 MP/embedded-basemap-legend renders, never caches degraded relief, and emits `X-Basemap-Cache: hit`. `scripts/warm-cache` runs at `nice -n 15` after `scripts/deploy` succeeds to pre-populate `SeamCutStore`, `BasemapCache` and `RenderCache`.
- Inter is the only font: editor via `public/stylesheets/raw/fonts.css`, maps via `mapserver/fonts/fonts.list` (alias `inter`). Never add Arial or Verdana. Fonts change pixels, so rerun the render tests.
- Native polygon opacity goes through the MapScript style parser. Assigning an unknown SWIG property silently does nothing.
- `RenderedImage` writes GDAL TIFF through an owned temp file because `getBytes()` doesn't support that driver.
- MapServer selects the first output format of a name. `_loadOutputFormats` removes the built-in one first, or our options are silently ignored.
- Raster layers skip the vector-only connection and encoding setup and use `GDAL_NUM_THREADS=ALL_CPUS`.
- Both editors request `output=png` for interactive previews (the server keeps vector maps lossless PNG and encodes relief previews as 4:4:4 JPEG via `/usr/local/bin/simplemappr-encode-preview`); downloads and API defaults remain lossless.
- `moveLayerUp` changes drawing order, not `layerObj->index`.

### Detailed relief

- It is opt-in with `SIMPLEMAPPR_DETAILED_RELIEF=1`. The cutoff is when the preview scale bar ends at ≤200 km, as measured by `PreviewScale` on the native 200 px, three-interval bar. Never treat it as the viewport span.
- `ReliefTileCache` is the only writer of the disposable `relief-cache` volume. Never give GDAL an unbounded remote source or write detail data into `map-data`. Limits are in [development.md](docs/development.md#detailed-relief-internals).
- Calibrate tone against low-relief land patches, not the whole image histogram (the 177 km Alps fixture checks the Po plain). Keep blue-green lowlands and brown/cream uplands close to the Natural Earth overview.
- Clip land polygons to the mosaic's geographic coverage before projecting the mask on Lambert/polar views (or when `blueMarble` water polygons are needed), or Lambert views lose land. Cylindrical/geographic views use the native `ne_10m_land` shapefile directly as the mask. Split clip rectangles at the antimeridian and keep coastline and water holes.
- Internal raster and land-mask layers never appear in document state or service capabilities.
- Relief caches aren't backed up; the feature flag is validated and kept on recovery.
- Keep WMS normalized bbox, CRS and axis order separate from its default world map, and include the native aspect-adjusted extent.

### Lambert seams

- Lambert output joins longitudes without `+over`, so the seam is at `lon_0`+180 while MapServer cuts only at ±180. `wrapLambertLayers` slits unlabelled shapefile polygon and line layers along that meridian through an `<OGRVRTWarpedLayer>` (`SrcRegion` clipped to `[-84, 85]` + pre-projected to the target Lambert CRS). Don't cut only the shapes that cross the seam: the cut also reorders the points of the others, which changes pixels.
- `SeamCutStore` is the only writer of the disposable `seam-cache` volume. It stores the result of that same VRT, so stored and live cuts draw identical pixels. Keep every attribute: region layers filter on them. It returns null (cut while drawing) instead of failing a render.
- `WrappedRasterSource` creates private per-request three-world VRTs for global WGS84 rasters and sets `lon_wrap` to the actual central meridian. It runs after the final projection and before detailed terrain. WMS uses its actual GetMap CRS; capabilities, WFS and SVG don't wrap.
- The hotspots source has an undrawn `outer limit` record with an unclosed ring. Select drawn records with the `SQLITE` dialect (in the seam cut and in `hotspots-2016.vrt`); `OGRSQL` runs the spatial test first, and the ring then fails the whole layer.
- Never rewrite imagery or force whole-image loading to close a seam.
- Geographic close-ups crossing ±180° omit the non-canonical half with or without detailed relief. Compare feature-on and feature-off renders before blaming the tile cache or clipping.

## Application

- The original map document is the canonical request. Keep `bbox_map`, `projection_map` and `origin_map` together. Responses include `rendered_origin`, which the browser echoes into `origin_map`. Projection changes need explicit extent transformation. Never mutate the shared projection registry per request.
- Sub-path deployments: `SIMPLEMAPPR_URL` has a path behind a prefix-stripping proxy. Links, assets, redirects and `MAPPR_MAPS_URL` use `SiteUrl::path()` / `{{ base }}`; browser requests use `baseUrl`. Never hardcode a root-relative URL. Run the modern HTTP tests with `SIMPLEMAPPR_URL` unset.
- Guest defaults: `config/defaults.php`; overrides: ignored `config/conf.php`.
- Region names go through `PlaceNames`. An exact name wins (Sudan is not South Sudan). A country's name shades all its map units in the same `SUBREGION` (Iraq with Kurdistan, France without French Guiana); a unit's own name shades only that unit. A name nobody has exactly falls back to matching by its ending (Korea). `RegionNamesTest` checks that every country the app offers is found.
- Errors are logged; binary responses stay clean. The 11 GeoPHP deprecations must never reach a response body.
- Every standalone page extends `views/base.html` with the `.page`/`.card` structure and no inline layout (`TemplateTest` enforces this). Tab fragments are XHR-only; a direct visit gets a 303 to `/?locale=…#tabs=NAME`, and the hash restore takes names because positions shift by role.
- The modern suite is PHPUnit 13. Don't delete the archived suites, and never claim a modern pass covers persistence.

## Persistence and accounts

- MariaDB 11.8.9 is pinned by digest with no published port. Never log deployment credentials. `database-init` is the only schema, provision and lookup writer.
- `scripts/migrate-database` creates or verifies `20261020000000` and refuses implicit adoption. Never run `db/legacy-migrations`. Adopted shares stay private until the owner creates a token.
- Every saved-map operation uses the server-side uid. No role bypasses map ownership. Mutations require session CSRF.
- `SavedMapDocument` owns the versioned settings allowlist (case-sensitive layer names, viewport tuple). Settings JSON is not GeoJSON.
- `Map::create` never overwrites another map silently: `save[mid]` updates the open map while its title is unchanged, and any other title collision is a 409 unless `save[replace]=1`, which editors send only after asking. Keep both fields out of the map document. See [Saving to My Maps](docs/frontend.md#saving-to-my-maps).
- Private previews use `TemporaryImage` outside public assets behind an expiring owner-checked route. Guest names carry 128 random bits.

### Social sign-in

- `SocialLoginConfig` owns fixed endpoints and credential validation, with no Composer and no network. `SocialLogin` owns state, PKCE, the bounded exchange, Google nonce and claims, and the GitHub profile.
- GitHub sends an explicit empty scope and calls `GET https://api.github.com/user` with a bearer header. Identities are `oauth:github:<id>` and `oidc:google:<issuer/subject hash>`.
- Never select ownership by name or email, never link accounts by email, and never assign the owner's UID. Store no provider email or tokens. New accounts are ordinary users.
- The owner login is at `OwnerLogin::path()` (`SIMPLEMAPPR_OWNER_LOGIN_PATH`, default `/owner`). It is unlinked, `noindex`, and a 404 without an owner. Never list it in `robots.txt`. `check-config` rejects bad values, and backups keep the value.
- Local and provider sessions use separate credential fingerprints. Database and session state use separate volumes.
- Keep SameSite=Lax because providers return query callbacks. Callbacks keep the `SIMPLEMAPPR_URL` prefix. Secure cookies come from the configured HTTPS origin, never from forwarded headers. Apache logs omit query strings and referrers, and show every application page as `/index.php`, which also keeps share tokens out. The application must not log request addresses or IPs either; `Router::_countUse` has Apache log only the time and `usage API|WMS|WFS`. Keep `ErrorLog` at server level in `docker/apache.conf`: set only in the virtual host, errors go to a file inside the container. Its `ErrorLogFormat` leaves out the visitor's IP and referrer.

## Imports and services

- `ImportData` parses bounded bytes with explicit encoding, rejects XML entities, and never unlinks a caller's path. Multipart uploads must pass `is_uploaded_file`.
- `RemoteImport` validates every DNS answer and redirect, pins the address, verifies TLS and ignores inherited proxies. Its 15 s deadline includes a killable DNS process; bodies are capped at 5 MiB decoded and headers at 64 KiB. Never add a private-host override in production.
- `OgcService` bounds KVP and XML requests. Advertise only tested CRS values. MapServer errors stay XML; API errors stay JSON.
- `Tests/smoke/check-import-boundary` runs from the host and checks real transport limits.

## Frontend

- Keep the Node digest and lock integrity pinned. PHP serves `public/build/manifest.json` and never writes assets.
- Vendored Jcrop, ColorPicker and Tiny Circleslider keep their hashes and notices; npm audit doesn't cover them.
- Browser documents follow schema v1. Accept `[]` only as an empty dictionary. Preserve raw invalid rows, underscore layer names and explicit `false`.
- Browser state is scoped to the owner or guest namespace. Only signed-in owners migrate legacy history. Never store CSRF or transport fields.

### Canvas editor

- Keep differences between Classic and Beta limited to the UI wherever possible. Aim for the same defaults, import and export behavior, navigation, undo history and preview performance in both editors. Check both when changing shared behavior.
- `/beta` (`canvas/src`, React) sits beside the classic editor at `/`. It is unlisted: never link to it from the classic editor, the other pages or the README, and keep it `noindex`. The owner requires pixel-identical maps and downloads from both for the same settings, so never draw the map in the browser or give the canvas its own render path. [frontend.md](docs/frontend.md#the-two-editors) lists what keeps them equal; run `Tests/browser/canvas.mjs` after touching requests, defaults or layers.
- Layers are drawn in the order they arrive in the request. Send them in `shapefiles.yml` order.
- Change `Utility::makeCoordinates` and `canvas/src/coords.ts` together, and add the case to `Tests/fixtures/coordinates.json`.

## Private release operations

- Push and open PRs for this repo as the `jky7` GitHub account. If `gh auth status` shows another active account, run `gh auth switch -u jky7` first.

- Publish with the manual `Publish release` workflow (enter a version such as `4.1`). It refuses unless `Private release checks` passed on master, then `scripts/set-release-version` updates `CITATION.cff` and the About citation, commits, tags `vVERSION` and creates the release; Zenodo archives it. The all-versions DOI `10.5281/zenodo.23626206` never changes. Deploy afterwards.
- `Private release checks` runs in full on every push to master and on pull requests that could affect the deployed app. Pull requests that only touch `docs/`, root `*.md` files, `scripts/deploy` or `Tests/operations/` get just the quick job. Add a path to that list in `release.yml` only if neither the app nor a test in the full run uses it.
- Optional-dataset gates need the `optional_assets` workflow input.
- Every `SIMPLEMAPPR_*` variable in `compose.yaml` must be in `ENV_KEYS` in `scripts/release_bundle.py` (a test checks this), or backups, restores and owner password changes reject the `.env`.
- `scripts/backup` retains the running image under a `simplemappr-backup:` tag; `scripts/deploy` later prunes all but the three newest and those of the current and previous version and of backups under 14 days old, together with the backups in `~/simplemappr-recovery` that need them. `scripts/restore` only creates new projects and verifies the bundle before touching Docker.
- `Tests/browser` pins the Playwright image digest and its exact npm version. Owner credentials stay in a separate 0600 file and login is never traced. Keep private fixtures out of build output and receipts.
- Never run `check-browser` owner checks or `check-backup-restore` against the operator's main deployment.

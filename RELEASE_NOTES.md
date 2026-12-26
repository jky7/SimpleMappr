# Release Notes

## Since v4.1.1 (December 26, 2026)

### Maps & Relief
- **Smoother zoomed-out relief:** Added external averaged GeoTIFF overview sidecars (`.tif.ovr`, levels 2–32) built in `assets-init` without modifying the checksummed source rasters, and enabled bilinear resampling so world, continental, regional, and WMS relief maps draw smoothly without single-pixel speckling (#71).
- **Calibrated detailed relief:** Matched detailed colour and greyscale terrain tones to the Natural Earth overviews and set the detailed-terrain switch to a 200 km scale bar (#49, #51, #52, #54).
- **Greyscale relief options:** Switched primary greyscale relief to the Natural Earth hypsometric red channel and retained Gray Earth as an alternate (#60).
- **Retired Blue Marble:** Removed Blue Marble and obsolete About-page applications and credits (#59, #62).
- **Finer line widths:** Allowed line thickness down to `0.5` (#63).

### Editor & Interface
- **Smoother wheel zoom:** Reduced mouse-wheel zoom to `1.4×` per notch and fixed wheel zoom overshoot in Chromium and Zen/Firefox (#48, #50).
- **Visual polish:** Refreshed the site favicon, SVG icon, and Apple touch icon (thanks to `@micromoth` in #65), and updated the classic editor's initial basemap image to match the live server output (#67).
- **Admin & citation details:** Show hours and minutes for admin last-access times (#55) and use the repository URL in the About page citation (#58).

### Bug Fixes
- **Coordinates & text:** Preserved Unicode characters (non-Latin alphabets, prime/minute marks, and typographic minus signs `−`) and lowercase hemispheres (`45n`, `73w`) instead of mangling them through Windows-1252 (#67).
- **Country & region shading:** Fixed exact country matching (`Sudan` no longer shades `South Sudan`), multi-part countries (`United Kingdom`, `Belgium`, `Iraq`, `Serbia`) now shade all parts in their subregion, alternate spellings (`Cape Verde`, `Macau`, `Eswatini`) resolve, and blank list items no longer shade the entire world (#67).
- **Projections & overlays:** Fixed empty maps when switching to Australia Lambert or World Robinson from the world view, and fixed biodiversity hotspots failing in Lambert projections and WFS box queries (#67).
- **Drawings:** Imported drawings now receive a default visible style, and hatch styles on lines/points no longer crash MapServer (#67).
- **Deterministic VRT overview draws:** Prevented pooled single-source VRT handles (`hyp-greyscale.vrt`) from changing GDAL's overview resampling after the first draw in a worker (#71).

### Performance & Security
- **MapServer 8.6.7 & dependency updates:** Upgraded MapServer from 8.4.0 to 8.6.7 via `trixie-backports` to address open CVEs, and updated Composer and npm packages with security advisories (#68, #70).
- **Faster Lambert & layered renders:** Persisted Lambert seam cuts in a disposable cache (cutting typical North America Lambert renders from ~816 ms to ~195 ms and ecoregions from ~7 s to ~1 s) and skipped background rasters covered by a later opaque background (#53, #70).
- **Memory & render settings:** Capped GDAL's raster cache at 64 MB per worker to keep large relief downloads within container memory limits, fixed `SIMPLEMAPPR_RENDER_CACHE=0`, and ensured PNG compression options take effect (level 3 for opaque PNGs) (#70).

## Earlier Releases

- **v4.1.1 (2026-10-25):** Cut Lambert borders at the projection seam so they don't streak (#45); fixed About access-date timezone and citation version test (#46, #47).
- **v4.0 (2026-10-24):** Restored SimpleMappr on PHP 8.4 and MapServer 8 with private saved maps, Google/GitHub sign-in, pan/zoom, shaded relief, detailed close-zoom terrain, ecological layers, and modern Docker deployment.

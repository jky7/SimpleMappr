# Release Notes

## Since v4.2 (December 28, 2026)

### Maps & Relief
- **Zoomed-out relief and ecoregions:** Removed the overview sidecars and bilinear resampling added in #71 and #74, so these layers draw from the original sources again. `assets-init` deletes the old sidecars on upgrade (#79).
- **Crisper zoomed-out outlines:** Coastlines, borders, and region and drawing outlines get thinner as you zoom out, and coastlines are no longer drawn twice with Countries on (#82).

### Editor & Interface
- **What's new pop-up:** Signed-in users of the classic editor are told about recent changes once, with a button that opens What's new on the About tab.
- **Sharper previews:** High-resolution screens get previews at up to 2× their logical size. Downloads are unchanged by this (#82).
- **Smoother pan and zoom:** Recently seen views stay behind the map while you drag or zoom, and the wheel responds sooner (#81, #83).
- **Dragging from blank areas:** In the classic editor, a drag or scroll that starts where the map is still loading now moves the map. Before, it did nothing and could turn the map blue (#93).
- **Rotation handle:** The classic editor's rotation control, above the pan arrows, is now a curved two-way arrow with a tooltip instead of a plain grey square (#94).
- **Longer undo:** Undo and redo go back 20 steps, including pan and zoom (#83).
- **Layers and imports:** New layers get distinct colours, imports detect the text encoding and merge groups with the same title, and unreadable coordinate rows are flagged (#83).
- **Downloads:** The default size is now 3×, and PNG, JPEG, TIFF, SVG and Word files record their printed size (#83).
- **Safer saving:** Saving asks before replacing another of your saved maps with the same title (#87).
- **Map size and layout:** The classic editor's expanded view now fits the space beside its panels, the toolbar no longer clips Download on wide maps or overlaps on narrow ones, and the settings panel stays reachable with oversized saved maps (#86).

### Performance
- **Faster detailed terrain:** Relief tiles download up to 32 at a time, a compiled multi-threaded helper composites colour tiles ahead of drawing, and nearby tiles are prefetched after a full-detail preview (#73, #74, #76, #77).
- **Lighter relief previews:** On-screen previews with shaded relief are sent as high-quality JPEG, about 5–6 times smaller than PNG. Other previews and all downloads stay lossless (#84).
- **Fewer round trips:** Previews arrive in a single response, and close-up terrain shows an overview first while the detail loads (#77).
- **Cached base maps:** Rendered base layers are reused by previews, shared maps and exports for up to 7 days, and the cache is warmed after each deploy (#75).
- **Faster layers and Lambert maps:** Added shapefile spatial indexes and pre-projected the stored Lambert seam cuts (#73, #74).

### Privacy & Operations
- **No request logging:** The application no longer logs the IP address and full address of API, WMS and WFS requests. It records only the time and service of each answered request, and the API Log on the Administration tab is gone (#88).
- **Visible errors:** Application and Apache errors now appear in `docker compose logs app`, without visitors' IP addresses or referrers (#89).
- **Backups with memory settings:** Backup, restore and owner password changes accept a `.env` that sets the app and database memory limits (#85).
- **Optional C helpers:** Build with `SIMPLEMAPPR_NATIVE_HELPERS=0` to leave the compiled helpers out of the image (#85).
- **Deploy cleanup:** `scripts/deploy` removes old deploy images and week-old build cache after a successful deploy (#90).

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

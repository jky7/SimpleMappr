<?php

/**
 * SimpleMappr - create point maps for publications and presentations
 *
 * PHP Version >= 5.6
 *
 * @category  Class
 * @package   SimpleMappr
 * @author    David P. Shorthouse <davidpshorthouse@gmail.com>
 * @copyright 2010-2018 David P. Shorthouse
 * @license   MIT, https://github.com/dshorthouse/SimpleMappr/blob/master/LICENSE
 * @link      http://github.com/dshorthouse/SimpleMappr
 *
 * MIT LICENSE
 *
 * Permission is hereby granted, free of charge, to any person
 * obtaining a copy of this software and associated documentation
 * files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use,
 * copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the
 * Software is furnished to do so, subject to the following
 * conditions:
 *
 * The above copyright notice and this permission notice shall be
 * included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
 * OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
 * HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
 * WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 * FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
 * OTHER DEALINGS IN THE SOFTWARE.
 */
namespace SimpleMappr\Mappr\Application;

use SimpleMappr\Request;
use SimpleMappr\Utility;
use SimpleMappr\Header;
use SimpleMappr\Mappr\Mappr;

/**
 * Application class for SimpleMappr
 *
 * @category  Class
 * @package   SimpleMappr
 * @author    David P. Shorthouse <davidpshorthouse@gmail.com>
 * @copyright 2010-2018 David P. Shorthouse
 * @license   MIT, https://github.com/dshorthouse/SimpleMappr/blob/master/LICENSE
 * @link      http://github.com/dshorthouse/SimpleMappr
 */
class Application extends Mappr
{

    /**
     * Run a request, answering a repeated identical preview from the render cache.
     *
     * @return string
     */
    public static function respond()
    {
        $request = Request::getRequest();
        $inline = !empty($request->inline_preview) && empty($request->download) && in_array($request->output ?? 'png', ['png', 'pnga', 'jpg'], true);
        $key = \SimpleMappr\RenderCache::enabled() ? \SimpleMappr\RenderCache::key($request) : null;
        if ($key !== null && ($entry = \SimpleMappr\RenderCache::fetch($key)) !== null) {
            if ($inline) {
                if (($materialized = \SimpleMappr\RenderCache::materializeInline($key, $entry)) !== null) {
                    self::inlineHeaders();
                    header('X-Render-Cache: hit');
                    return self::packInlinePreview($materialized['meta'], $materialized['bytes']);
                }
            } else {
                Header::setHeader('json');
                header('X-Render-Cache: hit');
                return json_encode(\SimpleMappr\RenderCache::materialize($key, $entry));
            }
        }
        $application = (new static())
            ->set_basemapCache(new \SimpleMappr\BasemapCache())
            ->set_fastRasterPreview(empty($request->download) && ($request->output ?? 'png') === 'png')
            ->execute();
        if ($application->get_basemapCacheHit()) {
            header('X-Basemap-Cache: hit');
        }
        if ($application->detailedReliefUsed && !$application->detailedReliefDegraded && !$application->detailedReliefPending) {
            $application->prefetchSurroundingRelief();
        }
        if ($inline) {
            $frame = $application->createInlineOutput();
            // Never cache degraded relief or an interim fast-overview frame awaiting hi-res tiles.
            if ($key !== null && !$application->detailedReliefDegraded && !$application->detailedReliefPending) {
                \SimpleMappr\RenderCache::storeBytes($key, $frame['meta'], $frame['bytes'], $application->legendBytes, $application->scalebarBytes);
                header('X-Render-Cache: miss');
            }
            self::inlineHeaders();
            return self::packInlinePreview($frame['meta'], $frame['bytes']);
        }
        $body = $application->createOutput();
        // A relief render that fell back to the overview or is awaiting hi-res tiles must not be cached as the answer.
        if ($key !== null && !$application->detailedReliefDegraded && !$application->detailedReliefPending) {
            \SimpleMappr\RenderCache::store($key, json_decode($body, true));
            header('X-Render-Cache: miss');
        }
        return $body;
    }

    private static function inlineHeaders(): void
    {
        header('Content-Type: application/vnd.simplemappr.preview');
        header('Cache-Control: no-store, private');
        header('X-Content-Type-Options: nosniff');
    }

    private static function packInlinePreview(array $meta, string $bytes): string
    {
        $json = json_encode($meta, JSON_THROW_ON_ERROR);
        return pack('N', strlen($json)).$json.$bytes;
    }

    /** Create single-round-trip preview metadata + raw image bytes without writing temporary files to disk. */
    private function createInlineOutput(): array
    {
        $format = $this->request->output === 'pnga' ? 'pnga' : $this->request->output;
        $bytes = \SimpleMappr\RenderedImage::previewBytes($this->image, $this->map_obj, $format, $this->wantsFastRasterPreview(), $this->directBasemapPng);
        $mime = str_starts_with($bytes, "\xff\xd8") ? 'image/jpeg' : 'image/png';
        $meta = $this->_previewMetadata('', $mime);
        return ['meta' => $meta, 'bytes' => $bytes];
    }

    /** Trigger a detached low-priority 1-tile ring prefetch around a completed hi-res viewport so nearby pans hit warm cache. */
    private function prefetchSurroundingRelief(): void
    {
        if (getenv('SIMPLEMAPPR_RELIEF_PREFETCH') === '0' || !\SimpleMappr\DetailedRelief::enabled() || $this->detailedReliefPlan === null) { return; }
        $sources = array_values(array_intersect($this->detailedReliefSources, ['grey', 'colour']));
        if (!$sources) { return; }
        $plan = $this->detailedReliefPlan;
        $count = 1 << $plan['zoom'];
        $rx0 = max(-$count, $plan['x0'] - 1);
        $rx1 = min(2 * $count - 1, $plan['x1'] + 1);
        $ry0 = max(0, $plan['y0'] - 1);
        $ry1 = min($count - 1, $plan['y1'] + 1);
        if (($rx1 - $rx0 + 1) * ($ry1 - $ry0 + 1) > 120) { return; }
        $ringPlan = ['zoom' => $plan['zoom'], 'x0' => $rx0, 'x1' => $rx1, 'y0' => $ry0, 'y1' => $ry1];
        if (!is_dir(\SimpleMappr\DetailedRelief::CACHE) || is_link(\SimpleMappr\DetailedRelief::CACHE)) { return; }
        $missing = 0;
        foreach ($sources as $source) {
            foreach (\SimpleMappr\DetailedRelief::tileNames($ringPlan, $source) as $name) {
                if (!\SimpleMappr\ReliefTileCache::cachedTile(\SimpleMappr\DetailedRelief::CACHE.'/'.$name, $name)) {
                    $missing++;
                    if ($missing > 64) { return; }
                }
            }
        }
        if ($missing === 0) { return; }
        $script = ROOT.'/scripts/prefetch-detailed-relief';
        if (!is_file($script)) { return; }
        $cmd = sprintf(
            'nice -n 15 %s %s %d %d %d %d %d %s </dev/null >/dev/null 2>&1 &',
            escapeshellarg(PHP_BINDIR.'/php'),
            escapeshellarg($script),
            $ringPlan['zoom'],
            $ringPlan['x0'],
            $ringPlan['x1'],
            $ringPlan['y0'],
            $ringPlan['y1'],
            escapeshellarg(implode(',', $sources))
        );
        @exec($cmd);
    }

    /**
     * Implement getRequest method
     *
     * @return obj
     */
    public function getRequest()
    {
        return Request::getRequest();
    }

    /**
     * Implement createOutput method
     *
     * @return void
     */
    public function createOutput()
    {
        $format = $this->request->output;
        if ($this->request->download || in_array($format, ['tif','svg'], true)) {
            $extension = $format === 'pnga' ? 'png' : $format;
            $bytes = \SimpleMappr\RenderedImage::bytes($this->image, $this->map_obj, $this->request->output);
            Header::setHeader($extension, Utility::cleanFilename($this->request->file_name, $extension), strlen($bytes));
            return $bytes;
        }
        Header::setHeader('json');
        return json_encode($this->_defaultOutput());
    }

    /**
     * Produce an array for the default output
     *
     * @return array
     */
    private function _defaultOutput()
    {
        if ($this->wantsFastRasterPreview()) {
            $bytes = \SimpleMappr\RenderedImage::previewBytes($this->image, $this->map_obj, 'png', true, $this->directBasemapPng);
            $extension = str_starts_with($bytes, "\xff\xd8") ? 'jpg' : 'png';
            $this->image_url = \SimpleMappr\TemporaryImage::writeBytes($bytes, $extension)['url'];
        } else {
            $this->image_url = \SimpleMappr\TemporaryImage::write($this->image, $this->map_obj, $this->request->output === 'pnga' ? 'png' : $this->request->output)['url'];
        }
        return $this->_previewMetadata($this->image_url);
    }

    private function _previewMetadata(string $imageUrl, ?string $mime = null): array
    {
        $bbox = [
          sprintf('%.10f', $this->map_obj->extent->minx + $this->ox_pad),
          sprintf('%.10f', $this->map_obj->extent->miny + $this->oy_pad),
          sprintf('%.10f', $this->map_obj->extent->maxx - $this->ox_pad),
          sprintf('%.10f', $this->map_obj->extent->maxy - $this->oy_pad)
        ];

        $output = [
          'mapOutputImage'      => $imageUrl,
          'size'                => $this->image_size,
          'rendered_bbox'       => implode(",", $bbox),
          'rendered_rotation'   => $this->request->rotation,
          'rendered_projection' => $this->request->projection,
          'rendered_origin'     => $this->request->origin,
          'legend_url'          => $this->legend_url,
          'scalebar_url'        => $this->scalebar_url,
          'bad_points'          => $this->getBadPoints(),
          'bad_drawings'        => $this->getBadDrawings(),
          'relief_source'       => $this->detailedReliefUsed ? ['name'=>implode('; ',$this->detailSources(0)),'zoom'=>$this->detailedReliefZoom,'pixel_metres_at_equator'=>2*\SimpleMappr\DetailedRelief::HALF_WORLD/(256*(1<<$this->detailedReliefZoom)),'coverage'=>implode(' ',$this->detailSources(1)).' The overview fills uncovered areas.'] : null
        ];
        if ($mime !== null) { $output['mime'] = $mime; }
        if ($this->detailedReliefPending) { $output['detailed_pending'] = true; }

        return $output;
    }

    /** Name (0) or coverage (1) of each detailed source drawn on this map. */
    private function detailSources(int $field): array
    {
        $sources=[];
        if (array_intersect(['reliefgrey','reliefgreyalt','relief'],array_keys($this->detailedReliefLayers))) { $sources[]=['NASA/METI ASTER GDEM via NASA GIBS','Relief covers land between 83 degrees south and north.']; }
        if (isset($this->detailedReliefLayers['blueMarble'])) { $sources[]=['NASA/USGS Global WELD Landsat via NASA GIBS','Imagery covers land, circa 2000.']; }
        return array_column($sources,$field);
    }
}

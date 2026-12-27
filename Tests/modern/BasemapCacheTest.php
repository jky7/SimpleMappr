<?php
use PHPUnit\Framework\TestCase;
use SimpleMappr\BasemapCache;
use SimpleMappr\DetailedRelief;
use SimpleMappr\Mappr\Application\Application;
use SimpleMappr\Mappr\Mappr;

final class BasemapCacheTest extends TestCase
{
    private string $cacheDir;

    protected function setUp(): void
    {
        $this->cacheDir = sys_get_temp_dir().'/mappr-bm-test-'.bin2hex(random_bytes(8));
        mkdir($this->cacheDir, 0755, true);
    }

    protected function tearDown(): void
    {
        $this->removeTree($this->cacheDir);
    }

    private function renderBytes(array $request, ?BasemapCache $cache = null): array
    {
        $previous = $_REQUEST;
        try {
            $_REQUEST = $request;
            $app = new Application();
            if ($cache !== null) { $app->set_basemapCache($cache); }
            $app->execute();
            return [
                'bytes' => $app->get_image()->getBytes(),
                'hit' => (bool)$app->get_basemapCacheHit(),
                'detailedUsed' => (bool)$app->get_detailedReliefUsed(),
                'detailedZoom' => $app->get_detailedReliefZoom(),
            ];
        } finally {
            $_REQUEST = $previous;
        }
    }

    public function testDirectAndCachedBasemapAreByteIdenticalAcrossOverlaysAndProjections(): void
    {
        $cache = new BasemapCache($this->cacheDir);
        $shapes = Mappr::getShapefileConfig();

        // 1. World map: warm with empty basemap, then draw overlays (points, WKT, shaded region, grid, watermark).
        $worldBase = [
            'width' => 600, 'height' => 300, 'bbox_map' => '-180,-90,180,90',
            'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
            'layers' => ['countries' => 'on'], 'options' => ['legend' => 0, 'scalebar' => 0], 'watermark' => 0,
        ];
        $worldOverlays = array_replace($worldBase, [
            'layers' => ['countries' => 'on', 'grid' => 'on'] + (isset($shapes['countrynames']) ? ['countrynames' => 'on'] : []),
            'coords' => [['title' => 'Pts', 'data' => "45.4,-75.7\n51.5,-0.1", 'shape' => 'circle', 'size' => 10, 'color' => '200 20 20']],
            'regions' => [['title' => 'North', 'data' => 'Canada', 'color' => '120 180 120', 'border' => 'on']],
            'wkt' => [['title' => 'Box', 'data' => 'POLYGON((-10 35, 20 35, 20 55, -10 55, -10 35))', 'color' => '50 100 200', 'border' => 'on']],
            'watermark' => 1,
        ]);
        $warm = $this->renderBytes($worldBase, $cache);
        self::assertFalse($warm['hit']);
        $cached = $this->renderBytes($worldOverlays, $cache);
        self::assertTrue($cached['hit']);
        $direct = $this->renderBytes($worldOverlays);
        self::assertSame($direct['bytes'], $cached['bytes'], 'World basemap hit with overlays must be byte-identical.');

        // 2. North America Lambert with shaded regions (query_layer_0 must still be Lambert-wrapped on hit).
        $lambertBase = [
            'width' => 600, 'height' => 300, 'bbox_map' => '-180,-90,180,90',
            'projection' => 'esri:102009', 'projection_map' => 'epsg:4326', 'origin' => '-96',
            'layers' => ['countries' => 'on'] + (isset($shapes['relief']) ? ['relief' => 'on'] : []),
            'output' => isset($shapes['relief']) ? 'jpg' : 'png',
            'options' => ['legend' => 0, 'scalebar' => 0], 'watermark' => 0,
        ];
        $lambertOverlays = array_replace($lambertBase, [
            'output' => 'png',
            'coords' => [['title' => 'NA', 'data' => "45.4,-75.7\n40.7,-74.0\n49.3,-123.1", 'shape' => 'star', 'size' => 12, 'color' => '220 40 40']],
            'regions' => [['title' => 'CA', 'data' => 'Canada', 'color' => '200 160 80', 'border' => 'on']],
        ]);
        $warmLambert = $this->renderBytes($lambertBase, $cache);
        self::assertFalse($warmLambert['hit']);
        $cachedLambert = $this->renderBytes($lambertOverlays, $cache);
        self::assertTrue($cachedLambert['hit'], 'PNG download/preview should reuse the basemap warmed by a JPG preview.');
        $directLambert = $this->renderBytes($lambertOverlays);
        self::assertSame($directLambert['bytes'], $cachedLambert['bytes'], 'Lambert basemap hit with regions and points must be byte-identical.');

        // 2b. Projected Lambert with explicit metric bbox + graticules: BOTH miss and hit must match direct byte-for-byte.
        $projGrid = [
            'width' => 900, 'height' => 450,
            'projection' => 'esri:102009', 'projection_map' => 'esri:102009',
            'origin' => '-96', 'origin_map' => '-96',
            'bbox_map' => '-5000000,-2500000,5000000,2500000',
            'hide_gridlabel' => 'on', 'border_thickness' => '0.5',
            'layers' => ['countries' => 'on', 'grid' => 'on'],
            'coords' => [['title' => 'Wolves', 'data' => "45.5, -73.6\n58°31'58\"N, 100°21'44\"W", 'shape' => 'star', 'size' => 14, 'color' => '200 0 0', 'shadow' => 'on']],
            'options' => ['legend' => 0, 'scalebar' => 0], 'watermark' => 0,
        ];
        $directProj = $this->renderBytes($projGrid);
        $missProj = $this->renderBytes($projGrid, $cache);
        self::assertFalse($missProj['hit']);
        $hitProj = $this->renderBytes($projGrid, $cache);
        self::assertTrue($hitProj['hit']);
        self::assertSame($directProj['bytes'], $missProj['bytes'], 'Projected miss render must match direct render byte-for-byte.');
        self::assertSame($directProj['bytes'], $hitProj['bytes'], 'Projected hit render must match direct render byte-for-byte.');

        // 3. Ecoregions overview with mandatory ecological credits.
        if (isset($shapes['ecoregions'])) {
            $ecoBase = [
                'width' => 600, 'height' => 300, 'bbox_map' => '-180,-90,180,90',
                'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
                'layers' => ['ecoregions' => 'on'], 'options' => ['legend' => 0, 'scalebar' => 0], 'watermark' => 0,
            ];
            $ecoPts = array_replace($ecoBase, [
                'coords' => [['title' => 'Eco', 'data' => "0,0\n-15,-60", 'shape' => 'circle', 'size' => 10, 'color' => '0 0 0']],
            ]);
            self::assertFalse($this->renderBytes($ecoBase, $cache)['hit']);
            $cachedEco = $this->renderBytes($ecoPts, $cache);
            self::assertTrue($cachedEco['hit']);
            $directEco = $this->renderBytes($ecoPts);
            self::assertSame($directEco['bytes'], $cachedEco['bytes'], 'Ecoregions basemap hit with credits must be byte-identical.');
        }

        // 4. Detailed relief colour Alps: must preserve detailedRelief metadata, ASTER credits and exact pixels.
        if (DetailedRelief::enabled() && isset($shapes['relief'])) {
            $alpsBase = [
                'width' => 600, 'height' => 300, 'bbox_map' => '6.5,45.8,6.9,46.0',
                'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
                'layers' => ['relief' => 'on', 'countries' => 'on'],
                'options' => ['legend' => 0, 'scalebar' => 0], 'watermark' => 0,
            ];
            $alpsPts = array_replace($alpsBase, [
                'coords' => [['title' => 'Peak', 'data' => '45.9,6.7', 'shape' => 'circle', 'size' => 10, 'color' => '220 20 20']],
            ]);
            $warmAlps = $this->renderBytes($alpsBase, $cache);
            self::assertFalse($warmAlps['hit']);
            self::assertTrue($warmAlps['detailedUsed']);
            $cachedAlps = $this->renderBytes($alpsPts, $cache);
            self::assertTrue($cachedAlps['hit']);
            self::assertTrue($cachedAlps['detailedUsed']);
            self::assertSame($warmAlps['detailedZoom'], $cachedAlps['detailedZoom']);
            $directAlps = $this->renderBytes($alpsPts);
            self::assertSame($directAlps['bytes'], $cachedAlps['bytes'], 'Detailed relief basemap hit must be byte-identical.');
        }
    }

    public function testSkipsTransparentSvgAndRotatedRenders(): void
    {
        $cache = new BasemapCache($this->cacheDir);
        $base = [
            'width' => 400, 'height' => 200, 'bbox_map' => '-180,-90,180,90',
            'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
            'layers' => ['countries' => 'on'], 'options' => ['legend' => 0, 'scalebar' => 0], 'watermark' => 0,
        ];
        foreach ([['output' => 'pnga'], ['output' => 'svg', 'download' => 1], ['rotation' => 15]] as $override) {
            $req = array_replace($base, $override);
            self::assertFalse($this->renderBytes($req, $cache)['hit']);
            self::assertFalse($this->renderBytes($req, $cache)['hit']);
        }
        self::assertSame([], glob($this->cacheDir.'/??/*.json') ?: []);
    }

    public function testDisableFlagValidationAndLruEviction(): void
    {
        $cache = new BasemapCache($this->cacheDir, 20000);
        self::assertTrue($cache->isEnabled());

        $previous = getenv('SIMPLEMAPPR_RENDER_CACHE');
        try {
            putenv('SIMPLEMAPPR_RENDER_CACHE=0');
            self::assertFalse($cache->isEnabled());
        } finally {
            putenv($previous === false ? 'SIMPLEMAPPR_RENDER_CACHE' : 'SIMPLEMAPPR_RENDER_CACHE='.$previous);
        }

        // Corrupt and symlinked entries fail closed as misses.
        $badKey = str_repeat('b', 64);
        $sub = $this->cacheDir.'/bb';
        mkdir($sub, 0755, true);
        file_put_contents($sub.'/'.$badKey.'.png', 'not-a-png');
        file_put_contents($sub.'/'.$badKey.'.pgw', "1\n0\n0\n-1\n0\n0\n");
        file_put_contents($sub.'/'.$badKey.'.json', json_encode(['created' => time(), 'detailedReliefUsed' => false, 'detailedReliefZoom' => null, 'detailedReliefLayers' => []]));
        self::assertNull($cache->fetch($badKey));

        unlink($sub.'/'.$badKey.'.png');
        symlink($sub.'/'.$badKey.'.pgw', $sub.'/'.$badKey.'.png');
        self::assertNull($cache->fetch($badKey));

        // Trim evicts old entries when over budget while keeping recently touched ones protected.
        $oldKey = str_repeat('1', 64);
        $freshKey = str_repeat('2', 64);
        foreach ([$oldKey => time() - 120, $freshKey => time()] as $k => $mtime) {
            $dir = $this->cacheDir.'/'.substr($k, 0, 2);
            if (!is_dir($dir)) { mkdir($dir, 0755, true); }
            file_put_contents($dir.'/'.$k.'.png', "\x89PNG\r\n\x1a\n".str_repeat('x', 15000));
            file_put_contents($dir.'/'.$k.'.pgw', "1\n0\n0\n-1\n0\n0\n");
            file_put_contents($dir.'/'.$k.'.json', json_encode(['created' => $mtime, 'detailedReliefUsed' => false, 'detailedReliefZoom' => null, 'detailedReliefLayers' => []]));
            touch($dir.'/'.$k.'.json', $mtime);
        }
        $cache->trim();
        self::assertFileDoesNotExist($this->cacheDir.'/11/'.$oldKey.'.json');
        self::assertFileExists($this->cacheDir.'/22/'.$freshKey.'.json');
    }

    public function testHttpPreviewReusesSharedBasemapAcrossDistinctOverlays(): void
    {
        if (getenv('SIMPLEMAPPR_RENDER_CACHE') === '0') {
            self::markTestSkipped('Render cache is disabled.');
        }
        $base = rtrim(getenv('SIMPLEMAPPR_TEST_URL') ?: 'http://127.0.0.1', '/');
        $post = static function (array $data) use ($base): array {
            $headers = [];
            $ch = curl_init($base.'/application.json');
            curl_setopt_array($ch, [
                CURLOPT_POST => true,
                CURLOPT_POSTFIELDS => http_build_query($data),
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_TIMEOUT => 20,
                CURLOPT_HEADERFUNCTION => static function ($h, $line) use (&$headers) { $headers[] = $line; return strlen($line); },
            ]);
            $body = curl_exec($ch);
            $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            curl_close($ch);
            return [$code, $body, implode('', $headers)];
        };

        $req = [
            'width' => 600, 'height' => 300, 'bbox_map' => '-180,-90,180,90',
            'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
            'layers' => ['countries' => 'on'], 'output' => 'png',
        ];
        [$code1, $body1] = $post($req);
        if ($code1 === 0) { self::markTestSkipped('HTTP test server is not reachable.'); }
        self::assertSame(200, $code1, (string)$body1);

        $uniqueLat = round(10 + (mt_rand(1, 5000) / 1000), 4);
        $reqWithPoints = $req + ['coords' => [['title' => 'T', 'data' => $uniqueLat.',-75.7', 'shape' => 'circle', 'size' => 10, 'color' => '0 0 0']]];
        [$code2, $body2, $headers2] = $post($reqWithPoints);
        self::assertSame(200, $code2, (string)$body2);
        self::assertMatchesRegularExpression('/^X-Basemap-Cache:\s*hit\b/im', $headers2);
    }

    private function removeTree(string $directory): void
    {
        if (is_link($directory) || !is_dir($directory)) { return; }
        foreach (scandir($directory) ?: [] as $entry) {
            if ($entry === '.' || $entry === '..') { continue; }
            $path = $directory.'/'.$entry;
            if (!is_link($path) && is_dir($path)) { $this->removeTree($path); }
            else { @unlink($path); }
        }
        @rmdir($directory);
    }
}

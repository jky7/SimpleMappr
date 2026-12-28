<?php
use PHPUnit\Framework\TestCase;
use SimpleMappr\BasemapCache;
use SimpleMappr\Mappr\Application\Application;
use SimpleMappr\RenderCache;

final class OutlineAndPreviewScaleTest extends TestCase
{
    private function render(array $request, ?BasemapCache $cache = null): Application
    {
        $previous = $_REQUEST;
        try {
            $_REQUEST = $request;
            $app = new Application();
            if ($cache !== null) { $app->set_basemapCache($cache); }
            return $app->execute();
        } finally {
            $_REQUEST = $previous;
        }
    }

    private function layerWidth(Application $app, string $name): float
    {
        $layer = $app->get_map_obj()->getLayerByName($name);
        self::assertNotNull($layer, 'Expected layer '.$name);
        return (float)$layer->getClass(0)->getStyle(0)->width;
    }

    public function testCountriesOmitsDuplicateBaseCoastlineWhileKeepingBaseWhenCountriesIsOff(): void
    {
        $withCountries = $this->render([
            'width' => 600, 'height' => 300, 'bbox_map' => '-180,-90,180,90',
            'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
            'layers' => ['countries' => 'on'], 'options' => ['legend' => 0, 'scalebar' => 0],
        ]);
        self::assertContains('countries', $withCountries->get_renderLayers());
        self::assertNotContains('base', $withCountries->get_renderLayers());
        self::assertNull($withCountries->get_map_obj()->getLayerByName('base'));

        $withoutCountries = $this->render([
            'width' => 600, 'height' => 300, 'bbox_map' => '-180,-90,180,90',
            'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
            'layers' => [], 'options' => ['legend' => 0, 'scalebar' => 0],
        ]);
        self::assertContains('base', $withoutCountries->get_renderLayers());
        self::assertNotNull($withoutCountries->get_map_obj()->getLayerByName('base'));
    }

    public function testDynamicBasemapOutlinesTaperSmoothlyWhenZoomedOutAndRespectThicknessSlider(): void
    {
        $common = [
            'width' => 900, 'height' => 450,
            'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
            'layers' => ['countries' => 'on', 'stateprovinces' => 'on'],
            'options' => ['legend' => 0, 'scalebar' => 0],
        ];
        $close = $this->render($common + ['bbox_map' => '-80,40,-72,44', 'border_thickness' => '1.25']);
        $mid = $this->render($common + ['bbox_map' => '-135,10,-35,60', 'border_thickness' => '1.25']);
        $world = $this->render($common + ['bbox_map' => '-180,-90,180,90', 'border_thickness' => '1.25']);

        $wClose = $this->layerWidth($close, 'countries');
        $wMid = $this->layerWidth($mid, 'countries');
        $wWorld = $this->layerWidth($world, 'countries');

        self::assertEqualsWithDelta(1.25, $wClose, 0.001, 'Regional/local zoom keeps full border_thickness');
        self::assertLessThan($wClose, $wMid);
        self::assertLessThan($wMid, $wWorld);
        self::assertEqualsWithDelta(0.775, $wWorld, 0.02, 'Global 900x450 view tapers default 1.25 to ~0.775 px');
        self::assertEqualsWithDelta($wWorld, $this->layerWidth($world, 'stateprovinces'), 0.0001);

        // Slider still controls relative thickness proportionally at world scale, with a visible floor.
        $thin = $this->render($common + ['bbox_map' => '-180,-90,180,90', 'border_thickness' => '0.5']);
        $thick = $this->render($common + ['bbox_map' => '-180,-90,180,90', 'border_thickness' => '2']);
        self::assertGreaterThanOrEqual(0.35, $this->layerWidth($thin, 'countries'));
        self::assertLessThan($wWorld, $this->layerWidth($thin, 'countries'));
        self::assertGreaterThan($wWorld, $this->layerWidth($thick, 'countries'));

        // Preview scale must not alter the logical zoom taper.
        $hiDpi = $this->render($common + ['bbox_map' => '-180,-90,180,90', 'border_thickness' => '1.25', 'preview_scale' => '1.5']);
        self::assertEqualsWithDelta($wWorld, $this->layerWidth($hiDpi, 'countries'), 0.0001);
    }

    public function testPreviewScaleRendersNativeHiDpiPixelsWithLogicalMetadataAndUnscaledLegendScalebar(): void
    {
        $req = [
            'width' => 600, 'height' => 300, 'bbox_map' => '-100,30,-60,55',
            'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
            'layers' => ['countries' => 'on'], 'inline_preview' => 1, 'output' => 'png',
            'coords' => [['title' => 'Wolves', 'data' => '45.5,-73.6', 'shape' => 'circle', 'size' => 10, 'color' => '200 0 0']],
        ];
        $oneX = $this->render($req);
        $hiDpi = $this->render($req + ['preview_scale' => '1.5']);

        $im1 = imagecreatefromstring($oneX->get_image()->getBytes());
        $imHi = imagecreatefromstring($hiDpi->get_image()->getBytes());
        self::assertSame([600, 300], [imagesx($im1), imagesy($im1)]);
        self::assertSame([900, 450], [imagesx($imHi), imagesy($imHi)]);
        imagedestroy($im1);
        imagedestroy($imHi);

        // Logical size, extent, scalebar and legend stay identical to 1x.
        self::assertSame([600.0, 300.0], array_map('floatval', $hiDpi->image_size));
        self::assertEqualsWithDelta($oneX->get_map_obj()->extent->minx + $oneX->get_ox_pad(), $hiDpi->get_map_obj()->extent->minx + $hiDpi->get_ox_pad(), 1e-6);
        self::assertEqualsWithDelta($oneX->get_map_obj()->extent->miny + $oneX->get_oy_pad(), $hiDpi->get_map_obj()->extent->miny + $hiDpi->get_oy_pad(), 1e-6);
        self::assertSame($oneX->get_scalebarBytes(), $hiDpi->get_scalebarBytes(), 'Preview scalebar must stay 1x');
        self::assertSame($oneX->get_legendBytes(), $hiDpi->get_legendBytes(), 'Preview legend must stay 1x');

        // Downloads ignore preview_scale completely.
        $dl = $this->render($req + ['download' => 1, 'download_factor' => 1, 'preview_scale' => '2']);
        $imDl = imagecreatefromstring($dl->get_image()->getBytes());
        self::assertSame([600, 300], [imagesx($imDl), imagesy($imDl)]);
        imagedestroy($imDl);

        // Full-screen HiDPI requests cap rendered output at <= 4 MP so previews stay fast and cacheable in BasemapCache.
        $capped = $this->render([
            'width' => 1920, 'height' => 1080, 'bbox_map' => '-100,30,-60,55',
            'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
            'layers' => ['countries' => 'on'], 'inline_preview' => 1, 'output' => 'png',
            'options' => ['legend' => 0, 'scalebar' => 0], 'preview_scale' => '2',
        ]);
        self::assertSame([2650, 1490], [(int)$capped->get_map_obj()->width, (int)$capped->get_map_obj()->height]);
        self::assertLessThanOrEqual(4000000, $capped->get_map_obj()->width * $capped->get_map_obj()->height);
    }

    public function testPreviewScalePreservesRenderedBoundsUnderPanRotationAndMinimumCreditSize(): void
    {
        $base = [
            'width' => 900, 'height' => 450, 'bbox_map' => '-100,30,-60,55',
            'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
            'layers' => ['countries' => 'on'], 'inline_preview' => 1, 'output' => 'png',
        ];
        foreach ([['pan' => '20,10'], ['rotation' => 30]] as $extra) {
            $oneX = $this->render($base + $extra);
            $hiDpi = $this->render($base + $extra + ['preview_scale' => '1.5']);
            foreach (['minx', 'maxx'] as $side) {
                $sign = $side === 'minx' ? 1 : -1;
                self::assertEqualsWithDelta(
                    $oneX->get_map_obj()->extent->{$side} + $sign * $oneX->get_ox_pad(),
                    $hiDpi->get_map_obj()->extent->{$side} + $sign * $hiDpi->get_ox_pad(),
                    1e-5,
                    'Preview scale must match 1x rendered_bbox for '.json_encode($extra).' ('.$side.')'
                );
            }
            foreach (['miny', 'maxy'] as $side) {
                $sign = $side === 'miny' ? 1 : -1;
                self::assertEqualsWithDelta(
                    $oneX->get_map_obj()->extent->{$side} + $sign * $oneX->get_oy_pad(),
                    $hiDpi->get_map_obj()->extent->{$side} + $sign * $hiDpi->get_oy_pad(),
                    1e-5,
                    'Preview scale must match 1x rendered_bbox for '.json_encode($extra).' ('.$side.')'
                );
            }
        }

        // Exact 160 px minimum width with ecological data credits must not fail at fractional preview_scale (round vs ceil).
        if (isset(\SimpleMappr\Mappr\Mappr::getShapefileConfig()['conservation'])) {
            $tiny = $this->render([
                'width' => 160, 'height' => 200, 'bbox_map' => '-100,30,-60,55',
                'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
                'layers' => ['conservation' => 'on'], 'inline_preview' => 1, 'output' => 'png',
                'preview_scale' => '1.12',
            ]);
            $im = imagecreatefromstring($tiny->get_image()->getBytes());
            self::assertSame([179, 224], [imagesx($im), imagesy($im)]);
            imagedestroy($im);
        }
    }

    public function testPreviewScaleWorksBitIdenticallyWithBasemapCacheAndKeysRenderCacheSeparately(): void
    {
        $cacheDir = sys_get_temp_dir().'/mappr-dpr-bm-'.bin2hex(random_bytes(8));
        mkdir($cacheDir, 0755, true);
        try {
            $cache = new BasemapCache($cacheDir);
            $req = [
                'width' => 600, 'height' => 300, 'bbox_map' => '-100,30,-60,50',
                'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
                'layers' => ['countries' => 'on'], 'inline_preview' => 1, 'output' => 'png',
                'preview_scale' => '1.5',
                'coords' => [['title' => 'Pt', 'data' => '45.5,-73.6', 'shape' => 'circle', 'size' => 10, 'color' => '200 0 0']],
            ];
            $direct = $this->render($req)->get_image()->getBytes();
            $miss = $this->render($req, $cache);
            $hit = $this->render($req, $cache);
            self::assertFalse($miss->get_basemapCacheHit());
            self::assertTrue($hit->get_basemapCacheHit());
            self::assertSame($direct, $miss->get_image()->getBytes());
            self::assertSame($direct, $hit->get_image()->getBytes());
        } finally {
            foreach (glob($cacheDir.'/??/*') ?: [] as $f) { @unlink($f); }
            foreach (glob($cacheDir.'/??') ?: [] as $d) { @rmdir($d); }
            @unlink($cacheDir.'/.trim');
            @rmdir($cacheDir);
        }

        // RenderCache treats omitted, 1 and 1.0 identically, and separates >1.0 scales.
        $base = (object)['output' => 'png', 'download' => false, 'width' => 600.0, 'bbox_map' => '-10,-10,10,10'];
        $one = (object)(((array)$base) + ['preview_scale' => 1.0]);
        $hi = (object)(((array)$base) + ['preview_scale' => 1.5]);
        self::assertSame(RenderCache::key($base), RenderCache::key($one));
        self::assertNotSame(RenderCache::key($base), RenderCache::key($hi));
    }

    public function testInvalidPreviewScaleIsRejected(): void
    {
        foreach ([0.5, 0, -1, 2.5, 10] as $bad) {
            try {
                $this->render([
                    'width' => 600, 'height' => 300, 'bbox_map' => '-100,30,-60,50',
                    'layers' => ['countries' => 'on'], 'preview_scale' => $bad,
                ]);
                self::fail('Expected InvalidArgumentException for preview_scale='.$bad);
            } catch (\InvalidArgumentException $e) {
                self::assertStringContainsString('Preview scale', $e->getMessage());
            }
        }
    }
}

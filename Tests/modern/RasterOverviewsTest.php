<?php
use PHPUnit\Framework\TestCase;
use SimpleMappr\AssetProfiles;
use SimpleMappr\Mappr\Application\Application;
use SimpleMappr\Mappr\Mappr;
use SimpleMappr\RasterOverviews;
use SimpleMappr\WrappedRasterSource;

final class RasterOverviewsTest extends TestCase
{
    public function testEnsureBuildsVerifiesIsIdempotentAndLeavesSourceUntouched(): void
    {
        $root = sys_get_temp_dir().'/mappr-ovr-test-'.bin2hex(random_bytes(8));
        mkdir($root.'/HYP_HR_SR_OB_DR', 0755, true);
        try {
            $tif = $root.'/HYP_HR_SR_OB_DR/HYP_HR_SR_OB_DR.tif';
            $this->makeCheckerboardTif($tif, 256, 128);
            $sourceHash = hash_file('sha256', $tif);
            $manifest = [
                'schemaVersion' => 1,
                'assets' => [
                    [
                        'basename' => 'HYP_HR_SR_OB_DR',
                        'destination' => 'HYP_HR_SR_OB_DR',
                        'components' => [['name' => 'HYP_HR_SR_OB_DR.tif']],
                    ],
                    [
                        'basename' => 'land_shallow_topo_21600',
                        'destination' => 'blueMarble',
                        'components' => [['name' => 'land_shallow_topo_21600.tif']],
                    ],
                ],
            ];

            // Missing overview fails --check without writing anything.
            try {
                RasterOverviews::ensure($manifest, $root, true);
                self::fail('Accepted missing raster overview.');
            } catch (RuntimeException $error) {
                self::assertStringContainsString('Missing raster overview', $error->getMessage());
            }
            self::assertFileDoesNotExist($tif.'.ovr');

            // Build creates external .tif.ovr and .tif.bilin.vrt, leaves source .tif untouched, and removes staging dirs.
            self::assertSame(1, RasterOverviews::ensure($manifest, $root, false));
            self::assertFileExists($tif.'.ovr');
            self::assertFileExists(RasterOverviews::bilinearVrtPath($tif));
            self::assertSame(0644, fileperms($tif.'.ovr') & 0777);
            self::assertSame(0644, fileperms(RasterOverviews::bilinearVrtPath($tif)) & 0777);
            self::assertSame($sourceHash, hash_file('sha256', $tif));
            self::assertSame([], glob($root.'/HYP_HR_SR_OB_DR/.ovr-*'));

            // Check and idempotent rebuild both pass without rewriting the .ovr or .bilin.vrt.
            $ovrHash = hash_file('sha256', $tif.'.ovr');
            $vrtHash = hash_file('sha256', RasterOverviews::bilinearVrtPath($tif));
            self::assertSame(1, RasterOverviews::ensure($manifest, $root, true));
            self::assertSame(1, RasterOverviews::ensure($manifest, $root, false));
            self::assertSame($ovrHash, hash_file('sha256', $tif.'.ovr'));
            self::assertSame($vrtHash, hash_file('sha256', RasterOverviews::bilinearVrtPath($tif)));

            // Corrupt overview fails --check, and install rebuilds it cleanly.
            file_put_contents($tif.'.ovr', 'corrupt');
            try {
                RasterOverviews::ensure($manifest, $root, true);
                self::fail('Accepted corrupt raster overview.');
            } catch (RuntimeException $error) {
                self::assertStringContainsString('Corrupt raster overview', $error->getMessage());
            }
            self::assertSame(1, RasterOverviews::ensure($manifest, $root, false));
            self::assertTrue(RasterOverviews::valid($tif, $tif.'.ovr'));

            // Symlinked overview is rejected on both --check and install.
            unlink($tif.'.ovr');
            symlink($tif, $tif.'.ovr');
            foreach ([true, false] as $check) {
                try {
                    RasterOverviews::ensure($manifest, $root, $check);
                    self::fail('Accepted symlinked raster overview.');
                } catch (RuntimeException $error) {
                    self::assertStringContainsString('symlink', $error->getMessage());
                }
            }
        } finally {
            $this->removeTree($root);
        }
    }

    public function testProfileTargetsMatchActiveReliefLayersOnly(): void
    {
        $root = sys_get_temp_dir().'/mappr-ovr-profiles-'.bin2hex(random_bytes(8));
        mkdir($root, 0755, true);
        try {
            $expected = [
                'minimal-vector-v1' => [],
                'extended-vector-v1' => [],
                'gray-relief-v1' => ['HYP_HR_SR_OB_DR.tif', 'GRAY_HR_SR_OB_DR.tif'],
                'full-map-v1' => ['HYP_HR_SR_OB_DR.tif', 'GRAY_HR_SR_OB_DR.tif', 'NE2_HR_LC_SR_W_DR.tif'],
            ];
            foreach ($expected as $profileName => $basenames) {
                $found = [];
                foreach (AssetProfiles::selected($profileName)['manifests'] as $entry) {
                    $manifest = json_decode(file_get_contents(ROOT.'/'.$entry['path']), true, 512, JSON_THROW_ON_ERROR);
                    foreach (RasterOverviews::targets($manifest, $root) as $path) { $found[] = basename($path); }
                }
                self::assertSame($basenames, $found, 'Unexpected overview targets for '.$profileName);
            }
        } finally {
            $this->removeTree($root);
        }
    }

    public function testOverviewsAndBilinearResamplingSmoothDirectVrtAndWrappedLambertRenders(): void
    {
        $root = sys_get_temp_dir().'/mappr-ovr-render-'.bin2hex(random_bytes(8));
        mkdir($root, 0755, true);
        try {
            $tif = $root.'/checker.tif';
            $this->makeCheckerboardTif($tif, 1024, 512);
            RasterOverviews::build($tif, $tif.'.ovr');
            self::assertTrue(RasterOverviews::valid($tif, $tif.'.ovr'));

            // Single-band greyscale VRT (same pattern as config/hyp-greyscale.vrt).
            $vrt = $root.'/grey.vrt';
            file_put_contents($vrt, '<VRTDataset rasterXSize="1024" rasterYSize="512"><SRS>EPSG:4326</SRS><GeoTransform>-180,0.3515625,0,90,0,-0.3515625</GeoTransform><VRTRasterBand dataType="Byte" band="1"><ColorInterp>Gray</ColorInterp><SimpleSource><SourceFilename relativeToVRT="1">checker.tif</SourceFilename><SourceBand>1</SourceBand><SrcRect xOff="0" yOff="0" xSize="1024" ySize="512"/><DstRect xOff="0" yOff="0" xSize="1024" ySize="512"/></SimpleSource></VRTRasterBand></VRTDataset>');

            $wrapper = new WrappedRasterSource();
            $wrappedTif = $wrapper->prepare($tif, -96);
            $wrappedVrt = $wrapper->prepare($vrt, -96);
            self::assertNotNull($wrappedTif);
            self::assertNotNull($wrappedVrt);

            $cases = [
                'direct' => [$tif, 'EPSG:4326'],
                'grey_vrt' => [$vrt, 'EPSG:4326'],
                'wrapped_tif' => [$wrappedTif['path'], $wrappedTif['projection']],
                'wrapped_vrt' => [$wrappedVrt['path'], $wrappedVrt['projection']],
            ];
            foreach ($cases as $label => [$data, $projection]) {
                $map = msLoadMapFromString('MAP SIZE 60 40 EXTENT -4000000 -2000000 4000000 2000000 PROJECTION "+proj=lcc +lat_1=20 +lat_2=60 +lat_0=40 +lon_0=-96 +ellps=GRS80 +datum=NAD83 +units=m +no_defs" END END', $root, null);
                $layer = new \layerObj($map);
                $layer->name = 'relief';
                $layer->type = MS_LAYER_RASTER;
                $layer->status = MS_DEFAULT;
                $layer->data = $data;
                $layer->setProjection($projection);
                $layer->addProcessing('RESAMPLE=BILINEAR');
                $gd = imagecreatefromstring($map->draw()->getBytes());
                $values = [];
                for ($y = 10; $y < 30; $y++) {
                    for ($x = 15; $x < 45; $x++) {
                        $values[] = (imagecolorat($gd, $x, $y) >> 16) & 255;
                    }
                }
                imagedestroy($gd);
                self::assertGreaterThanOrEqual(120, min($values), $label.' should average the checkerboard instead of sampling single pixels.');
                self::assertLessThanOrEqual(135, max($values), $label.' should average the checkerboard instead of sampling single pixels.');
            }
        } finally {
            $this->removeTree($root);
        }
    }

    public function testMapprEnablesBilinearResamplingOnReliefLayers(): void
    {
        if (!isset(Mappr::getShapefileConfig()['reliefgrey'])) {
            self::markTestSkipped('Requires an installed relief profile.');
        }
        $previous = $_REQUEST;
        try {
            $_REQUEST = [
                'width' => 300, 'height' => 150,
                'bbox_map' => '-180,-90,180,90',
                'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
                'layers' => ['reliefgrey' => 'on'],
                'options' => ['legend' => 0, 'scalebar' => 0],
                'watermark' => 0,
            ];
            $application = (new Application())->execute();
            $layer = $application->get_map_obj()->getLayerByName('reliefgrey');
            self::assertNotNull($layer);
            // Unrotated EPSG:4326 uses the GDAL bilinear VRT directly so MapServer stays on fast msDrawGDAL.
            self::assertStringEndsWith('hyp-greyscale.vrt', strtolower($layer->data));
            self::assertSame('ALWAYS', $layer->getProcessingKey('CLOSE_CONNECTION'));
            $second = (new Application())->execute();
            self::assertSame($application->get_image()->getBytes(), $second->get_image()->getBytes(), 'Repeated VRT overview draws must remain deterministic.');

            // Projected views keep MapServer RESAMPLE=BILINEAR alongside GDAL overviews.
            $_REQUEST['projection'] = 'esri:102009';
            $projected = (new Application())->execute();
            $projLayer = $projected->get_map_obj()->getLayerByName('reliefgrey');
            self::assertNotNull($projLayer);
            self::assertSame('BILINEAR', $projLayer->getProcessingKey('RESAMPLE'));
        } finally {
            $_REQUEST = $previous;
        }
    }

    private function makeCheckerboardTif(string $tif, int $width, int $height): void
    {
        $png = $tif.'.png';
        $image = imagecreatetruecolor($width, $height);
        $white = imagecolorallocate($image, 255, 255, 255);
        $black = imagecolorallocate($image, 0, 0, 0);
        for ($y = 0; $y < $height; $y++) {
            for ($x = 0; $x < $width; $x++) {
                imagesetpixel($image, $x, $y, (($x + $y) & 1) === 0 ? $black : $white);
            }
        }
        imagepng($image, $png);
        imagedestroy($image);
        $process = proc_open(['gdal_translate', '-q', '-a_srs', 'EPSG:4326', '-a_ullr', '-180', '90', '180', '-90', $png, $tif], [['file', '/dev/null', 'r'], ['file', '/dev/null', 'a'], ['file', '/dev/null', 'a']], $pipes);
        self::assertIsResource($process);
        self::assertSame(0, proc_close($process));
        unlink($png);
    }

    private function removeTree(string $directory): void
    {
        if (is_link($directory) || !is_dir($directory)) { return; }
        foreach (scandir($directory) ?: [] as $entry) {
            if ($entry === '.' || $entry === '..') { continue; }
            $path = $directory.'/'.$entry;
            if (!is_link($path) && is_dir($path)) { $this->removeTree($path); }
            else { unlink($path); }
        }
        rmdir($directory);
    }
}

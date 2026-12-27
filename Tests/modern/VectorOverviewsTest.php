<?php
use PHPUnit\Framework\TestCase;
use SimpleMappr\Mappr\Application\Application;
use SimpleMappr\Mappr\Mappr;
use SimpleMappr\VectorOverviews;

final class VectorOverviewsTest extends TestCase
{
    public function testEnsureBuildsVerifiesIsIdempotentAndLeavesShapefileUntouched(): void
    {
        $root = sys_get_temp_dir().'/mappr-vecovr-test-'.bin2hex(random_bytes(8));
        mkdir($root.'/Ecoregions2017', 0755, true);
        try {
            $shp = $root.'/Ecoregions2017/Ecoregions2017.shp';
            $geojson = $root.'/eco.geojson';
            file_put_contents($geojson, json_encode([
                'type' => 'FeatureCollection',
                'features' => [[
                    'type' => 'Feature',
                    'properties' => ['COLOR' => '#44aa66'],
                    'geometry' => ['type' => 'Polygon', 'coordinates' => [[[-30, -20], [30, -20], [30, 20], [-30, 20], [-30, -20]]]],
                ]],
            ]));
            $process = proc_open(['ogr2ogr', '-q', $shp, $geojson], [['file', '/dev/null', 'r'], ['file', '/dev/null', 'a'], ['file', '/dev/null', 'a']], $pipes);
            self::assertIsResource($process);
            self::assertSame(0, proc_close($process));
            unlink($geojson);

            $sourceHash = hash_file('sha256', $shp);
            $manifest = [
                'schemaVersion' => 1,
                'assets' => [[
                    'basename' => 'Ecoregions2017',
                    'destination' => 'Ecoregions2017',
                    'components' => [['name' => 'Ecoregions2017.shp'], ['name' => 'Ecoregions2017.dbf'], ['name' => 'Ecoregions2017.shx']],
                ]],
            ];
            $tif = VectorOverviews::overviewPath($shp);
            $ovr = $tif.'.ovr';

            try {
                VectorOverviews::ensure($manifest, $root, true);
                self::fail('Accepted missing vector overview.');
            } catch (RuntimeException $error) {
                self::assertStringContainsString('Missing vector overview', $error->getMessage());
            }
            self::assertFileDoesNotExist($tif);

            self::assertSame(1, VectorOverviews::ensure($manifest, $root, false));
            self::assertFileExists($tif);
            self::assertFileExists($ovr);
            self::assertTrue(VectorOverviews::valid($tif, $ovr));
            $wrapped = (new \SimpleMappr\WrappedRasterSource())->prepare($tif, -96);
            self::assertNotNull($wrapped, 'Vector overview GeoTransform must match [-180,90..180,-90] for Lambert wrapping.');
            self::assertSame(0644, fileperms($tif) & 0777);
            self::assertSame($sourceHash, hash_file('sha256', $shp));
            self::assertSame([], glob($root.'/Ecoregions2017/.vecovr-*'));

            $tifHash = hash_file('sha256', $tif);
            self::assertSame(1, VectorOverviews::ensure($manifest, $root, true));
            self::assertSame(1, VectorOverviews::ensure($manifest, $root, false));
            self::assertSame($tifHash, hash_file('sha256', $tif));

            file_put_contents($tif, 'corrupt');
            try {
                VectorOverviews::ensure($manifest, $root, true);
                self::fail('Accepted corrupt vector overview.');
            } catch (RuntimeException $error) {
                self::assertStringContainsString('Corrupt vector overview', $error->getMessage());
            }
            self::assertSame(1, VectorOverviews::ensure($manifest, $root, false));
            self::assertTrue(VectorOverviews::valid($tif, $ovr));

            unlink($tif);
            symlink($shp, $tif);
            foreach ([true, false] as $check) {
                try {
                    VectorOverviews::ensure($manifest, $root, $check);
                    self::fail('Accepted symlinked vector overview.');
                } catch (RuntimeException $error) {
                    self::assertStringContainsString('symlink', $error->getMessage());
                }
            }
        } finally {
            $this->removeTree($root);
        }
    }

    public function testMapprUsesEcoregionsRasterOverviewWhenZoomedOutAndVectorWhenZoomedInOrSvg(): void
    {
        if (!isset(Mappr::getShapefileConfig()['ecoregions'])) {
            self::markTestSkipped('Requires installed full-map-v1 ecoregions dataset.');
        }
        $previous = $_REQUEST;
        try {
            $_REQUEST = ['width' => 600, 'height' => 300, 'bbox_map' => '-180,-90,180,90', 'layers' => ['ecoregions' => 'on'], 'options' => ['legend' => 0, 'scalebar' => 0], 'watermark' => 0];
            $world = (new Application())->execute();
            self::assertSame(MS_LAYER_RASTER, $world->get_map_obj()->getLayerByName('ecoregions')->type);

            $_REQUEST['bbox_map'] = '-10,40,10,50';
            $zoomed = (new Application())->execute();
            self::assertSame(MS_LAYER_POLYGON, $zoomed->get_map_obj()->getLayerByName('ecoregions')->type);

            $_REQUEST['bbox_map'] = '-180,-90,180,90';
            $_REQUEST['output'] = 'svg';
            $_REQUEST['download'] = 1;
            $svg = (new Application())->execute();
            self::assertSame(MS_LAYER_POLYGON, $svg->get_map_obj()->getLayerByName('ecoregions')->type);
        } finally {
            $_REQUEST = $previous;
        }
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

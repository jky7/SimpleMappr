<?php
use PHPUnit\Framework\TestCase;
use SimpleMappr\SpatialIndexes;

final class SpatialIndexesTest extends TestCase
{
    public function testEnsureBuildsVerifiesIsIdempotentAndLeavesShapefileUntouched(): void
    {
        $root = sys_get_temp_dir().'/mappr-qix-test-'.bin2hex(random_bytes(8));
        mkdir($root.'/10m_physical', 0755, true);
        try {
            $shp = $root.'/10m_physical/box.shp';
            $geojson = $root.'/box.geojson';
            file_put_contents($geojson, json_encode([
                'type' => 'FeatureCollection',
                'features' => [[
                    'type' => 'Feature',
                    'properties' => ['name' => 'box'],
                    'geometry' => ['type' => 'Polygon', 'coordinates' => [[[-10, -10], [10, -10], [10, 10], [-10, 10], [-10, -10]]]],
                ]],
            ]));
            $process = proc_open(['ogr2ogr', '-q', $shp, $geojson], [['file', '/dev/null', 'r'], ['file', '/dev/null', 'a'], ['file', '/dev/null', 'a']], $pipes);
            self::assertIsResource($process);
            self::assertSame(0, proc_close($process));
            unlink($geojson);

            $sourceHashes = [
                'shp' => hash_file('sha256', $root.'/10m_physical/box.shp'),
                'dbf' => hash_file('sha256', $root.'/10m_physical/box.dbf'),
                'shx' => hash_file('sha256', $root.'/10m_physical/box.shx'),
            ];
            $manifest = [
                'schemaVersion' => 1,
                'assets' => [[
                    'basename' => 'box',
                    'destination' => '10m_physical',
                    'components' => [['name' => 'box.shp'], ['name' => 'box.dbf'], ['name' => 'box.shx']],
                ]],
            ];
            $qix = $root.'/10m_physical/box.qix';

            // Missing .qix fails --check without writing anything.
            try {
                SpatialIndexes::ensure($manifest, $root, true);
                self::fail('Accepted missing spatial index.');
            } catch (RuntimeException $error) {
                self::assertStringContainsString('Missing spatial index', $error->getMessage());
            }
            self::assertFileDoesNotExist($qix);

            // Build creates valid .qix, leaves checksummed shapefile components untouched, and cleans staging.
            self::assertSame(1, SpatialIndexes::ensure($manifest, $root, false));
            self::assertFileExists($qix);
            self::assertTrue(SpatialIndexes::valid($qix));
            self::assertSame(0644, fileperms($qix) & 0777);
            self::assertSame($sourceHashes['shp'], hash_file('sha256', $root.'/10m_physical/box.shp'));
            self::assertSame($sourceHashes['dbf'], hash_file('sha256', $root.'/10m_physical/box.dbf'));
            self::assertSame($sourceHashes['shx'], hash_file('sha256', $root.'/10m_physical/box.shx'));
            self::assertSame([], glob($root.'/10m_physical/.qix-*'));

            // Check and idempotent rebuild both pass without rewriting.
            $qixHash = hash_file('sha256', $qix);
            self::assertSame(1, SpatialIndexes::ensure($manifest, $root, true));
            self::assertSame(1, SpatialIndexes::ensure($manifest, $root, false));
            self::assertSame($qixHash, hash_file('sha256', $qix));

            // Corrupt .qix fails --check, and install rebuilds it cleanly.
            file_put_contents($qix, 'corrupt');
            try {
                SpatialIndexes::ensure($manifest, $root, true);
                self::fail('Accepted corrupt spatial index.');
            } catch (RuntimeException $error) {
                self::assertStringContainsString('Corrupt spatial index', $error->getMessage());
            }
            self::assertSame(1, SpatialIndexes::ensure($manifest, $root, false));
            self::assertTrue(SpatialIndexes::valid($qix));

            // Symlinked .qix is rejected on both --check and install.
            unlink($qix);
            symlink($shp, $qix);
            foreach ([true, false] as $check) {
                try {
                    SpatialIndexes::ensure($manifest, $root, $check);
                    self::fail('Accepted symlinked spatial index.');
                } catch (RuntimeException $error) {
                    self::assertStringContainsString('symlink', $error->getMessage());
                }
            }
        } finally {
            $this->removeTree($root);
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

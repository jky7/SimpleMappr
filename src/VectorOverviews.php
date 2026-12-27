<?php
namespace SimpleMappr;

/**
 * Builds and verifies external rasterized overview sidecars for huge static vector datasets
 * (currently RESOLVE Ecoregions2017) without modifying the checksummed source shapefiles.
 */
final class VectorOverviews
{
    public const WIDTH = 4320;
    public const HEIGHT = 2160;
    public const LEVELS = [2, 4, 8];
    public const ECOREGIONS_BASENAME = 'Ecoregions2017';
    private const BUILD_TIMEOUT_SECONDS = 120;
    private const INFO_TIMEOUT_SECONDS = 15;
    private const MAX_INFO_BYTES = 1048576;

    /**
     * Return installed Ecoregions shapefile (.shp) paths declared in a manifest.
     *
     * @return string[]
     */
    public static function targets(array $manifest, string $dataRoot): array
    {
        if (($manifest['schemaVersion'] ?? null) !== 1 || !is_array($manifest['assets'] ?? null) || is_link($dataRoot) || !is_dir($dataRoot)) {
            throw new \RuntimeException('Invalid asset manifest or destination.');
        }
        $paths = [];
        foreach ($manifest['assets'] as $asset) {
            if (($asset['basename'] ?? '') !== self::ECOREGIONS_BASENAME) { continue; }
            self::relative($asset['destination'] ?? '');
            $destination = $dataRoot;
            foreach (explode('/', $asset['destination']) as $segment) {
                $destination .= '/'.$segment;
                if (is_link($destination)) { throw new \RuntimeException('Unsafe asset directory.'); }
            }
            foreach ($asset['components'] ?? [] as $component) {
                $name = $component['name'] ?? '';
                if (!str_ends_with(strtolower($name), '.shp') || basename($name) !== $name) { continue; }
                $paths[] = $destination.'/'.$name;
            }
        }
        return $paths;
    }

    public static function overviewPath(string $shp): string
    {
        return substr($shp, 0, -4).'.ovr.tif';
    }

    /** Ensure every target vector dataset in the manifest has a valid external raster overview sidecar. */
    public static function ensure(array $manifest, string $dataRoot, bool $check): int
    {
        $count = 0;
        foreach (self::targets($manifest, $dataRoot) as $shp) {
            if (is_link($shp) || !is_file($shp)) {
                throw new \RuntimeException('Missing or unsafe vector dataset: '.basename($shp));
            }
            $tif = self::overviewPath($shp);
            $ovr = $tif.'.ovr';
            if (is_link($tif) || is_link($ovr)) {
                throw new \RuntimeException('Vector overview cannot be a symlink: '.basename($tif));
            }
            if (is_file($tif) && is_file($ovr) && self::valid($tif, $ovr)) {
                $count++;
                continue;
            }
            if ($check) {
                throw new \RuntimeException(((is_file($tif) || is_file($ovr)) ? 'Corrupt' : 'Missing').' vector overview: '.basename($tif));
            }
            self::sweepStaging(dirname($shp));
            self::build($shp, $tif);
            $count++;
        }
        return $count;
    }

    /** Render the static Ecoregions shapefile into an RGBA GeoTIFF + external overviews and publish atomically. */
    public static function build(string $shp, string $tif): void
    {
        $resolvedShp = realpath($shp);
        if (is_link($shp) || !is_file($shp) || $resolvedShp === false) {
            throw new \RuntimeException('Missing or unsafe vector dataset: '.basename($shp));
        }
        $ovr = $tif.'.ovr';
        if (is_link($tif) || is_link($ovr)) {
            throw new \RuntimeException('Vector overview cannot be a symlink: '.basename($tif));
        }
        if (!extension_loaded('MapScript')) {
            throw new \RuntimeException('MapScript extension is required to build vector overviews.');
        }
        $directory = dirname($resolvedShp);
        $stage = $directory.'/.vecovr-'.bin2hex(random_bytes(8));
        if (!mkdir($stage, 0700)) {
            throw new \RuntimeException('Cannot create vector overview staging directory.');
        }
        try {
            $stagedTif = $stage.'/'.basename($tif);
            $stagedOvr = $stagedTif.'.ovr';
            // MapServer treats EXTENT as pixel-center-to-pixel-center, so inset by half a pixel to produce an exact [-180,90..180,-90] GeoTransform compatible with WrappedRasterSource.
            $halfX = 180.0 / self::WIDTH;
            $halfY = 90.0 / self::HEIGHT;
            $extent = sprintf('%.12F %.12F %.12F %.12F', -180.0 + $halfX, -90.0 + $halfY, 180.0 - $halfX, 90.0 - $halfY);
            $map = \msLoadMapFromString(
                'MAP MAXSIZE 5000 SIZE '.self::WIDTH.' '.self::HEIGHT.' EXTENT '.$extent.' '.
                'PROJECTION "init=epsg:4326" END '.
                'OUTPUTFORMAT NAME gtiff DRIVER "GDAL/GTiff" IMAGEMODE RGBA TRANSPARENT ON FORMATOPTION "COMPRESS=DEFLATE" FORMATOPTION "TILED=YES" END '.
                'IMAGETYPE gtiff END',
                $directory,
                null
            );
            $layer = new \layerObj($map);
            $layer->name = 'ecoregions';
            $layer->type = MS_LAYER_POLYGON;
            $layer->status = MS_DEFAULT;
            $layer->setConnectionType(MS_SHAPEFILE, '');
            $layer->data = $resolvedShp;
            $layer->setProjection('EPSG:4326');
            $layer->updateFromString('LAYER CLASS STYLE COLOR [COLOR] OUTLINECOLOR 30 30 30 END END END');
            $image = $map->draw();
            $image->save($stagedTif, $map);
            if (!is_file($stagedTif) || filesize($stagedTif) <= 0) {
                throw new \RuntimeException('Cannot render vector overview: '.basename($tif));
            }
            $command = array_merge(
                ['gdaladdo', '-ro', '-q', '-r', 'average', '--config', 'COMPRESS_OVERVIEW', 'DEFLATE', '--config', 'TILED_OVERVIEW', 'YES', '--config', 'GDAL_CACHEMAX', '64', $stagedTif],
                array_map('strval', self::LEVELS)
            );
            self::runCommand($command, self::BUILD_TIMEOUT_SECONDS, 4096);
            if (is_link($stagedTif) || is_link($stagedOvr) || !self::valid($stagedTif, $stagedOvr)) {
                throw new \RuntimeException('Generated vector overview failed verification: '.basename($tif));
            }
            foreach ([[$stagedOvr, $ovr], [$stagedTif, $tif]] as [$source, $target]) {
                $handle = fopen($source, 'r+b');
                if ($handle === false || !fsync($handle) || !fclose($handle) || !chmod($source, 0644) || !rename($source, $target)) {
                    throw new \RuntimeException('Cannot publish vector overview: '.basename($target));
                }
            }
            if (!self::valid($tif, $ovr)) {
                throw new \RuntimeException('Published vector overview failed verification: '.basename($tif));
            }
        } finally {
            self::removeDirectory($stage);
        }
    }

    /** Verify that $tif is a 4320x2160 4-band RGBA GeoTIFF with all expected external overview levels. */
    public static function valid(string $tif, string $ovr): bool
    {
        clearstatcache(true, $tif);
        clearstatcache(true, $ovr);
        if (is_link($tif) || !is_file($tif) || !is_readable($tif) || filesize($tif) <= 0) { return false; }
        if (is_link($ovr) || !is_file($ovr) || !is_readable($ovr) || filesize($ovr) <= 0) { return false; }
        try {
            $stdout = self::runCommand(['gdalinfo', '-json', $tif], self::INFO_TIMEOUT_SECONDS, self::MAX_INFO_BYTES);
        } catch (\RuntimeException) {
            return false;
        }
        $info = json_decode($stdout, true);
        if (!is_array($info) || ($info['size'] ?? null) !== [self::WIDTH, self::HEIGHT]) { return false; }
        $grid = $info['geoTransform'] ?? null;
        if (!is_array($grid) || count($grid) !== 6
            || abs((float)$grid[0] + 180.0) > 1e-6 || abs((float)$grid[3] - 90.0) > 1e-6
            || abs((float)$grid[1] * self::WIDTH - 360.0) > 1e-6 || abs((float)$grid[5] * self::HEIGHT + 180.0) > 1e-6
            || abs((float)$grid[2]) > 1e-9 || abs((float)$grid[4]) > 1e-9) { return false; }
        $ovrReal = realpath($ovr);
        if ($ovrReal === false) { return false; }
        $attached = false;
        foreach ($info['files'] ?? [] as $file) {
            if (is_string($file) && ($file === $ovr || realpath($file) === $ovrReal)) { $attached = true; break; }
        }
        if (!$attached) { return false; }
        $bands = $info['bands'] ?? [];
        if (!is_array($bands) || count($bands) !== 4) { return false; }
        $expected = array_map(static fn(int $f): array => [intdiv(self::WIDTH, $f), intdiv(self::HEIGHT, $f)], self::LEVELS);
        foreach ($bands as $band) {
            $actual = [];
            foreach ($band['overviews'] ?? [] as $overview) {
                $dims = $overview['size'] ?? null;
                if (is_array($dims) && count($dims) === 2) { $actual[] = [(int)$dims[0], (int)$dims[1]]; }
            }
            if ($actual !== $expected) { return false; }
        }
        return true;
    }

    private static function relative(string $path): void
    {
        if (!preg_match('~^[A-Za-z0-9_./-]+$~D', $path) || str_starts_with($path, '/') || array_intersect(['..', '.'], explode('/', $path))) {
            throw new \RuntimeException('Unsafe asset path.');
        }
    }

    private static function sweepStaging(string $directory): void
    {
        foreach (glob($directory.'/.vecovr-*') ?: [] as $path) {
            if (!is_link($path) && is_dir($path)) { self::removeDirectory($path); }
        }
    }

    private static function removeDirectory(string $directory): void
    {
        if (is_link($directory) || !is_dir($directory)) { return; }
        foreach (scandir($directory) ?: [] as $entry) {
            if ($entry === '.' || $entry === '..') { continue; }
            $path = $directory.'/'.$entry;
            if (!is_link($path) && is_dir($path)) { self::removeDirectory($path); }
            else { @unlink($path); }
        }
        @rmdir($directory);
    }

    private static function runCommand(array $command, int $timeoutSeconds, int $maxStdoutBytes): string
    {
        $process = proc_open($command, [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        if (!is_resource($process)) {
            throw new \RuntimeException('Cannot run '.$command[0].'.');
        }
        stream_set_blocking($pipes[1], false);
        stream_set_blocking($pipes[2], false);
        $stdout = '';
        $stderr = '';
        $deadline = hrtime(true) / 1e9 + $timeoutSeconds;
        try {
            while (true) {
                $status = proc_get_status($process);
                $chunk = stream_get_contents($pipes[1]);
                if ($chunk !== false && $chunk !== '') {
                    $stdout .= $chunk;
                    if (strlen($stdout) > $maxStdoutBytes) { throw new \RuntimeException($command[0].' output exceeded limit.'); }
                }
                $errChunk = stream_get_contents($pipes[2]);
                if ($errChunk !== false && $errChunk !== '' && strlen($stderr) < 4096) {
                    $stderr .= substr($errChunk, 0, 4096 - strlen($stderr));
                }
                if (!$status['running']) { break; }
                if (hrtime(true) / 1e9 >= $deadline) { throw new \RuntimeException($command[0].' timed out.'); }
                $read = [$pipes[1], $pipes[2]];
                $write = null;
                $except = null;
                @stream_select($read, $write, $except, 0, 100000);
            }
            $tail = stream_get_contents($pipes[1]);
            if ($tail !== false && $tail !== '') {
                $stdout .= $tail;
                if (strlen($stdout) > $maxStdoutBytes) { throw new \RuntimeException($command[0].' output exceeded limit.'); }
            }
            $errTail = stream_get_contents($pipes[2]);
            if ($errTail !== false && $errTail !== '' && strlen($stderr) < 4096) {
                $stderr .= substr($errTail, 0, 4096 - strlen($stderr));
            }
            if ($status['exitcode'] !== 0) {
                throw new \RuntimeException($command[0].' failed'.($stderr !== '' ? ': '.trim($stderr) : '.'));
            }
            return $stdout;
        } catch (\Throwable $error) {
            proc_terminate($process, 9);
            throw $error;
        } finally {
            fclose($pipes[1]);
            fclose($pipes[2]);
            proc_close($process);
        }
    }
}

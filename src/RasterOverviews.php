<?php
namespace SimpleMappr;

/**
 * Builds and verifies external averaged GeoTIFF overview sidecars (.tif.ovr) for installed relief
 * rasters without modifying the checksummed source files.
 */
final class RasterOverviews
{
    public const LEVELS = [2, 4, 8, 16, 32];
    public const RELIEF_BASENAMES = ['HYP_HR_SR_OB_DR', 'NE2_HR_LC_SR_W_DR', 'GRAY_HR_SR_OB_DR'];
    private const BUILD_TIMEOUT_SECONDS = 300;
    private const INFO_TIMEOUT_SECONDS = 15;
    private const MAX_INFO_BYTES = 1048576;

    /**
     * Return installed relief GeoTIFF paths declared in a manifest.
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
            if (!in_array($asset['basename'] ?? '', self::RELIEF_BASENAMES, true)) { continue; }
            self::relative($asset['destination'] ?? '');
            $destination = $dataRoot;
            foreach (explode('/', $asset['destination']) as $segment) {
                $destination .= '/'.$segment;
                if (is_link($destination)) { throw new \RuntimeException('Unsafe asset directory.'); }
            }
            foreach ($asset['components'] ?? [] as $component) {
                $name = $component['name'] ?? '';
                if (!str_ends_with(strtolower($name), '.tif') || basename($name) !== $name) { continue; }
                $paths[] = $destination.'/'.$name;
            }
        }
        return $paths;
    }

    /** Ensure every relief GeoTIFF in the manifest has a valid external .tif.ovr sidecar and bilinear VRT. */
    public static function ensure(array $manifest, string $dataRoot, bool $check): int
    {
        $count = 0;
        foreach (self::targets($manifest, $dataRoot) as $tif) {
            if (is_link($tif) || !is_file($tif)) {
                throw new \RuntimeException('Missing or unsafe relief raster: '.basename($tif));
            }
            $ovr = $tif.'.ovr';
            if (is_link($ovr)) {
                throw new \RuntimeException('Raster overview cannot be a symlink: '.basename($ovr));
            }
            $vrt = self::bilinearVrtPath($tif);
            if (is_link($vrt)) {
                throw new \RuntimeException('Raster bilinear VRT cannot be a symlink: '.basename($vrt));
            }
            $ovrValid = is_file($ovr) && self::valid($tif, $ovr);
            $vrtValid = is_file($vrt) && self::validBilinearVrt($tif, $vrt);
            if ($ovrValid && $vrtValid) {
                $count++;
                continue;
            }
            if ($check) {
                if (!$ovrValid) {
                    throw new \RuntimeException((is_file($ovr) ? 'Corrupt' : 'Missing').' raster overview: '.basename($ovr));
                }
                throw new \RuntimeException((is_file($vrt) ? 'Corrupt' : 'Missing').' raster bilinear VRT: '.basename($vrt));
            }
            self::sweepStaging(dirname($tif));
            if (!$ovrValid) { self::build($tif, $ovr); }
            if (!$vrtValid) { self::buildBilinearVrt($tif, $vrt); }
            $count++;
        }
        return $count;
    }

    public static function bilinearVrtPath(string $tif): string
    {
        return $tif.'.bilin.vrt';
    }

    /** Build a tiny external GDAL VRT with native bilinear resampling so unrotated WGS84 reads stay on msDrawGDAL. */
    public static function buildBilinearVrt(string $tif, string $vrt): void
    {
        $resolvedTif = realpath($tif);
        if (is_link($tif) || !is_file($tif) || $resolvedTif === false) {
            throw new \RuntimeException('Missing or unsafe relief raster: '.basename($tif));
        }
        if (is_link($vrt)) {
            throw new \RuntimeException('Raster bilinear VRT cannot be a symlink: '.basename($vrt));
        }
        $directory = dirname($resolvedTif);
        $stage = $directory.'/.ovr-'.bin2hex(random_bytes(8));
        if (!mkdir($stage, 0700)) {
            throw new \RuntimeException('Cannot create overview staging directory.');
        }
        try {
            $base = basename($resolvedTif);
            $stagedTif = $stage.'/'.$base;
            if (!symlink($resolvedTif, $stagedTif)) {
                throw new \RuntimeException('Cannot link relief raster for VRT generation.');
            }
            $stagedVrt = $stage.'/'.$base.'.bilin.vrt';
            self::runCommand(['gdal_translate', '-q', '-of', 'VRT', $stagedTif, $stagedVrt], self::INFO_TIMEOUT_SECONDS, 4096);
            $xml = @file_get_contents($stagedVrt);
            if (!is_string($xml) || !str_contains($xml, '<SimpleSource>')) {
                throw new \RuntimeException('Generated raster bilinear VRT is invalid: '.basename($vrt));
            }
            $xml = str_replace('<SimpleSource>', '<SimpleSource resampling="bilinear">', $xml);
            $xml = preg_replace('/<SourceFilename relativeToVRT="[^"]*">[^<]*<\/SourceFilename>/', '<SourceFilename relativeToVRT="1">'.htmlspecialchars($base, ENT_XML1).'</SourceFilename>', $xml);
            if (!is_string($xml) || file_put_contents($stagedVrt, $xml) !== strlen($xml)) {
                throw new \RuntimeException('Cannot write raster bilinear VRT: '.basename($vrt));
            }
            $handle = fopen($stagedVrt, 'r+b');
            if ($handle === false || !fsync($handle) || !fclose($handle) || !chmod($stagedVrt, 0644) || !rename($stagedVrt, $vrt)) {
                throw new \RuntimeException('Cannot publish raster bilinear VRT: '.basename($vrt));
            }
            if (!self::validBilinearVrt($tif, $vrt)) {
                throw new \RuntimeException('Published raster bilinear VRT failed verification: '.basename($vrt));
            }
        } finally {
            self::removeDirectory($stage);
        }
    }

    public static function validBilinearVrt(string $tif, string $vrt): bool
    {
        clearstatcache(true, $vrt);
        if (!is_file($tif) || is_link($vrt) || !is_file($vrt) || !is_readable($vrt)) { return false; }
        $size = @filesize($vrt);
        if (!is_int($size) || $size <= 0 || $size > 65536) { return false; }
        $xml = @file_get_contents($vrt);
        return is_string($xml)
            && str_contains($xml, '<SimpleSource resampling="bilinear">')
            && str_contains($xml, '<SourceFilename relativeToVRT="1">'.htmlspecialchars(basename($tif), ENT_XML1).'</SourceFilename>');
    }

    /** Build an external averaged overview sidecar via a private staging directory and publish atomically. */
    public static function build(string $tif, string $ovr): void
    {
        $resolvedTif = realpath($tif);
        if (is_link($tif) || !is_file($tif) || $resolvedTif === false) {
            throw new \RuntimeException('Missing or unsafe relief raster: '.basename($tif));
        }
        if (is_link($ovr)) {
            throw new \RuntimeException('Raster overview cannot be a symlink: '.basename($ovr));
        }
        $directory = dirname($resolvedTif);
        $stage = $directory.'/.ovr-'.bin2hex(random_bytes(8));
        if (!mkdir($stage, 0700)) {
            throw new \RuntimeException('Cannot create overview staging directory.');
        }
        try {
            $stagedTif = $stage.'/'.basename($resolvedTif);
            if (!symlink($resolvedTif, $stagedTif)) {
                throw new \RuntimeException('Cannot link relief raster for overview generation.');
            }
            $stagedOvr = $stagedTif.'.ovr';
            $command = array_merge(
                ['gdaladdo', '-ro', '-q', '-r', 'average', '--config', 'COMPRESS_OVERVIEW', 'DEFLATE', '--config', 'TILED_OVERVIEW', 'YES', '--config', 'GDAL_CACHEMAX', '64', $stagedTif],
                array_map('strval', self::LEVELS)
            );
            self::runCommand($command, self::BUILD_TIMEOUT_SECONDS, 4096);
            if (is_link($stagedOvr) || !is_file($stagedOvr) || !self::valid($stagedTif, $stagedOvr)) {
                throw new \RuntimeException('Generated raster overview failed verification: '.basename($ovr));
            }
            $handle = fopen($stagedOvr, 'r+b');
            if ($handle === false || !fsync($handle) || !fclose($handle) || !chmod($stagedOvr, 0644) || !rename($stagedOvr, $ovr)) {
                throw new \RuntimeException('Cannot publish raster overview: '.basename($ovr));
            }
            if (!self::valid($tif, $ovr)) {
                throw new \RuntimeException('Published raster overview failed verification: '.basename($ovr));
            }
        } finally {
            self::removeDirectory($stage);
        }
    }

    /** Verify that GDAL opens the sidecar overview for $tif and exposes every expected level on every band. */
    public static function valid(string $tif, string $ovr): bool
    {
        if (!is_file($tif) || is_link($ovr) || !is_file($ovr) || !is_readable($ovr) || filesize($ovr) <= 0) {
            return false;
        }
        try {
            $stdout = self::runCommand(['gdalinfo', '-json', $tif], self::INFO_TIMEOUT_SECONDS, self::MAX_INFO_BYTES);
        } catch (\RuntimeException) {
            return false;
        }
        $info = json_decode($stdout, true);
        if (!is_array($info)) { return false; }
        $size = $info['size'] ?? null;
        if (!is_array($size) || count($size) !== 2 || !is_int($size[0]) || !is_int($size[1]) || $size[0] < 1 || $size[1] < 1) {
            return false;
        }
        $ovrReal = realpath($ovr);
        if ($ovrReal === false) { return false; }
        $attached = false;
        foreach ($info['files'] ?? [] as $file) {
            if (is_string($file) && ($file === $ovr || realpath($file) === $ovrReal)) { $attached = true; break; }
        }
        if (!$attached) { return false; }
        $expected = self::expectedSizes($size[0], $size[1]);
        $bands = $info['bands'] ?? [];
        if (!is_array($bands) || !$bands) { return false; }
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

    /** @return array<int, array{0: int, 1: int}> */
    public static function expectedSizes(int $width, int $height): array
    {
        $sizes = [];
        foreach (self::LEVELS as $factor) {
            $sizes[] = [max(1, intdiv($width + $factor - 1, $factor)), max(1, intdiv($height + $factor - 1, $factor))];
        }
        return $sizes;
    }

    private static function relative(string $path): void
    {
        if (!preg_match('~^[A-Za-z0-9_./-]+$~D', $path) || str_starts_with($path, '/') || array_intersect(['..', '.'], explode('/', $path))) {
            throw new \RuntimeException('Unsafe asset path.');
        }
    }

    private static function sweepStaging(string $directory): void
    {
        foreach (glob($directory.'/.ovr-*') ?: [] as $path) {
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
                    if (strlen($stdout) > $maxStdoutBytes) {
                        throw new \RuntimeException($command[0].' output exceeded limit.');
                    }
                }
                $errChunk = stream_get_contents($pipes[2]);
                if ($errChunk !== false && $errChunk !== '' && strlen($stderr) < 4096) {
                    $stderr .= substr($errChunk, 0, 4096 - strlen($stderr));
                }
                if (!$status['running']) { break; }
                if (hrtime(true) / 1e9 >= $deadline) {
                    throw new \RuntimeException($command[0].' timed out.');
                }
                $read = [$pipes[1], $pipes[2]];
                $write = null;
                $except = null;
                @stream_select($read, $write, $except, 0, 100000);
            }
            $tail = stream_get_contents($pipes[1]);
            if ($tail !== false && $tail !== '') {
                $stdout .= $tail;
                if (strlen($stdout) > $maxStdoutBytes) {
                    throw new \RuntimeException($command[0].' output exceeded limit.');
                }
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

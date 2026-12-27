<?php
namespace SimpleMappr;

/**
 * Builds and verifies external MapServer/GDAL spatial index sidecars (.qix) for installed
 * shapefiles without modifying the checksummed source files.
 */
final class SpatialIndexes
{
    private const BUILD_TIMEOUT_SECONDS = 60;

    /**
     * Return installed shapefile (.shp) paths declared in a manifest.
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

    /** Ensure every shapefile in the manifest has a valid external .qix spatial index sidecar. */
    public static function ensure(array $manifest, string $dataRoot, bool $check): int
    {
        $count = 0;
        foreach (self::targets($manifest, $dataRoot) as $shp) {
            if (is_link($shp) || !is_file($shp)) {
                throw new \RuntimeException('Missing or unsafe shapefile: '.basename($shp));
            }
            $qix = substr($shp, 0, -4).'.qix';
            if (is_link($qix)) {
                throw new \RuntimeException('Spatial index cannot be a symlink: '.basename($qix));
            }
            if (is_file($qix) && self::valid($qix)) {
                $count++;
                continue;
            }
            if ($check) {
                throw new \RuntimeException((is_file($qix) ? 'Corrupt' : 'Missing').' spatial index: '.basename($qix));
            }
            self::sweepStaging(dirname($shp));
            self::build($shp, $qix);
            $count++;
        }
        return $count;
    }

    /** Build a .qix spatial index via a private staging directory and publish atomically. */
    public static function build(string $shp, string $qix): void
    {
        $resolvedShp = realpath($shp);
        if (is_link($shp) || !is_file($shp) || $resolvedShp === false) {
            throw new \RuntimeException('Missing or unsafe shapefile: '.basename($shp));
        }
        if (is_link($qix)) {
            throw new \RuntimeException('Spatial index cannot be a symlink: '.basename($qix));
        }
        $directory = dirname($resolvedShp);
        $stem = pathinfo($resolvedShp, PATHINFO_FILENAME);
        if (!preg_match('/^[A-Za-z0-9_.-]+$/D', $stem)) {
            throw new \RuntimeException('Unsafe shapefile name: '.basename($resolvedShp));
        }
        $stage = $directory.'/.qix-'.bin2hex(random_bytes(8));
        if (!mkdir($stage, 0700)) {
            throw new \RuntimeException('Cannot create spatial index staging directory.');
        }
        try {
            if (!symlink($resolvedShp, $stage.'/'.$stem.'.shp')) {
                throw new \RuntimeException('Cannot link shapefile component for spatial index.');
            }
            foreach (['.shx', '.dbf', '.prj', '.cpg'] as $ext) {
                $source = $directory.'/'.$stem.$ext;
                if (is_file($source) && !is_link($source) && !symlink($source, $stage.'/'.$stem.$ext)) {
                    throw new \RuntimeException('Cannot link shapefile component for spatial index.');
                }
            }
            $stagedShp = $stage.'/'.$stem.'.shp';
            $stagedQix = $stage.'/'.$stem.'.qix';
            self::runCommand(
                ['ogrinfo', '-q', '-sql', 'CREATE SPATIAL INDEX ON "'.$stem.'"', $stagedShp],
                self::BUILD_TIMEOUT_SECONDS
            );
            if (is_link($stagedQix) || !is_file($stagedQix) || !self::valid($stagedQix)) {
                throw new \RuntimeException('Generated spatial index failed verification: '.basename($qix));
            }
            $handle = fopen($stagedQix, 'r+b');
            if ($handle === false || !fsync($handle) || !fclose($handle) || !chmod($stagedQix, 0644) || !rename($stagedQix, $qix)) {
                throw new \RuntimeException('Cannot publish spatial index: '.basename($qix));
            }
        } finally {
            self::removeDirectory($stage);
        }
    }

    /** Check that $qix is a readable non-symlink Shapelib QIX file (`SQT` magic header). */
    public static function valid(string $qix): bool
    {
        clearstatcache(true, $qix);
        if (is_link($qix) || !is_file($qix) || !is_readable($qix)) { return false; }
        $size = @filesize($qix);
        if (!is_int($size) || $size < 16) { return false; }
        $header = @file_get_contents($qix, false, null, 0, 3);
        return $header === 'SQT';
    }

    private static function relative(string $path): void
    {
        if (!preg_match('~^[A-Za-z0-9_./-]+$~D', $path) || str_starts_with($path, '/') || array_intersect(['..', '.'], explode('/', $path))) {
            throw new \RuntimeException('Unsafe asset path.');
        }
    }

    private static function sweepStaging(string $directory): void
    {
        foreach (glob($directory.'/.qix-*') ?: [] as $path) {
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

    private static function runCommand(array $command, int $timeoutSeconds): void
    {
        $process = proc_open($command, [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'a'], 2 => ['pipe', 'w']], $pipes);
        if (!is_resource($process)) {
            throw new \RuntimeException('Cannot run '.$command[0].'.');
        }
        stream_set_blocking($pipes[2], false);
        $stderr = '';
        $deadline = hrtime(true) / 1e9 + $timeoutSeconds;
        try {
            while (true) {
                $status = proc_get_status($process);
                $chunk = stream_get_contents($pipes[2]);
                if ($chunk !== false && $chunk !== '' && strlen($stderr) < 4096) {
                    $stderr .= substr($chunk, 0, 4096 - strlen($stderr));
                }
                if (!$status['running']) { break; }
                if (hrtime(true) / 1e9 >= $deadline) {
                    throw new \RuntimeException($command[0].' timed out.');
                }
                $read = [$pipes[2]];
                $write = null;
                $except = null;
                @stream_select($read, $write, $except, 0, 100000);
            }
            $tail = stream_get_contents($pipes[2]);
            if ($tail !== false && $tail !== '' && strlen($stderr) < 4096) {
                $stderr .= substr($tail, 0, 4096 - strlen($stderr));
            }
            if ($status['exitcode'] !== 0) {
                throw new \RuntimeException($command[0].' failed'.($stderr !== '' ? ': '.trim($stderr) : '.'));
            }
        } catch (\Throwable $error) {
            proc_terminate($process, 9);
            throw $error;
        } finally {
            fclose($pipes[2]);
            proc_close($process);
        }
    }
}

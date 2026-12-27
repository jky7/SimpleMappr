<?php
namespace SimpleMappr;

/**
 * Shared disposable cache of rendered basemap layers (background rasters, detailed terrain,
 * ecoregions, coastlines, borders, etc.) without user overlays (points, regions, WKT, labels,
 * graticules, watermark, credits). Any user plotting or editing overlays on a cached basemap
 * reuses the 1:1 lossless raster directly instead of redrawing the basemap from scratch.
 */
final class BasemapCache
{
    public const DIRECTORY = '/var/cache/simplemappr-render/basemaps';
    public const LIFETIME = 604800; // 7 days; RenderCache::version() invalidates on any code/data/config change.
    public const BUDGET = 536870912; // 512 MiB
    public const MAX_ENTRY_BYTES = 16777216; // 16 MiB
    public const MAX_PIXELS = 5000000; // Skip huge >5 MP exports so a single 5x download cannot churn the cache.
    private const PROTECT_SECONDS = 60;

    public function __construct(
        private string $directory = self::DIRECTORY,
        private int $budget = self::BUDGET,
        private int $lifetime = self::LIFETIME
    ) {}

    public function isEnabled(): bool
    {
        if (getenv('SIMPLEMAPPR_RENDER_CACHE') === '0') { return false; }
        if (is_link($this->directory)) { return false; }
        if (!is_dir($this->directory)) {
            $parent = dirname($this->directory);
            if (is_link($parent) || !is_dir($parent) || !is_writable($parent)) { return false; }
            $owner = @fileowner($parent);
            if (!@mkdir($this->directory, 0755, true) && !is_dir($this->directory)) { return false; }
            if (is_int($owner)) { @chown($this->directory, $owner); }
        }
        return !is_link($this->directory) && is_dir($this->directory) && is_writable($this->directory);
    }

    public function key(array $parameters): ?string
    {
        $encoded = json_encode([RenderCache::version(), $parameters]);
        return $encoded === false ? null : hash('sha256', $encoded);
    }

    /**
     * Return a verified cached basemap entry (['png', 'detailedReliefUsed', 'detailedReliefZoom',
     * 'detailedReliefLayers']) or null on miss.
     */
    public function fetch(string $key): ?array
    {
        $base = $this->basePath($key);
        $metaPath = $base.'.json';
        $pngPath = $base.'.png';
        $pgwPath = $base.'.pgw';
        if (is_link($metaPath) || is_link($pngPath) || is_link($pgwPath)
            || !is_file($metaPath) || !is_file($pngPath) || !is_file($pgwPath)) { return null; }
        $size = @filesize($pngPath);
        if (!is_int($size) || $size <= 0 || $size > self::MAX_ENTRY_BYTES) { return null; }
        $header = @file_get_contents($pngPath, false, null, 0, 8);
        if ($header === false || !str_starts_with($header, "\x89PNG\r\n\x1a\n")) { return null; }
        $raw = @file_get_contents($metaPath);
        $entry = $raw === false ? null : json_decode($raw, true);
        if (!is_array($entry) || !is_int($entry['created'] ?? null) || $entry['created'] < time() - $this->lifetime) { return null; }
        if (!is_bool($entry['detailedReliefUsed'] ?? null)
            || !is_array($entry['detailedReliefLayers'] ?? null)
            || ($entry['detailedReliefZoom'] !== null && !is_int($entry['detailedReliefZoom']))) { return null; }
        if ((@filemtime($metaPath) ?: 0) < time() - 30) { @touch($metaPath); }
        return [
            'png' => $pngPath,
            'detailedReliefUsed' => $entry['detailedReliefUsed'],
            'detailedReliefZoom' => $entry['detailedReliefZoom'],
            'detailedReliefLayers' => $entry['detailedReliefLayers'],
        ];
    }

    /**
     * Store a lossless basemap PNG + exact pixel-center worldfile + metadata atomically.
     * Returns the published PNG path on success, or null on failure (never breaks a render).
     */
    public function store(string $key, \imageObj $image, float $minx, float $maxy, float $cellsize, array $meta): ?string
    {
        $tmpPng = null;
        $tmpPgw = null;
        $tmpMeta = null;
        try {
            $base = $this->basePath($key);
            $subdir = dirname($base);
            $owner = @fileowner($this->directory);
            if (!is_dir($subdir)) {
                if (!@mkdir($subdir, 0755, true) && !is_dir($subdir)) { return null; }
                if (is_int($owner)) { @chown($subdir, $owner); }
            }
            if (is_link($subdir)) { return null; }
            $nonce = bin2hex(random_bytes(8));
            $tmpPng = $base.'.png.tmp.'.$nonce;
            $tmpPgw = $base.'.pgw.tmp.'.$nonce;
            $tmpMeta = $base.'.json.tmp.'.$nonce;
            $image->save($tmpPng);
            clearstatcache(true, $tmpPng);
            $size = @filesize($tmpPng);
            if (!is_file($tmpPng) || !is_int($size) || $size <= 0 || $size > self::MAX_ENTRY_BYTES) { return null; }
            $pgw = sprintf("%.15F\n0\n0\n%.15F\n%.15F\n%.15F\n", $cellsize, -$cellsize, $minx, $maxy);
            if (file_put_contents($tmpPgw, $pgw, LOCK_EX) !== strlen($pgw)) { return null; }
            $payload = json_encode([
                'created' => time(),
                'detailedReliefUsed' => (bool)($meta['detailedReliefUsed'] ?? false),
                'detailedReliefZoom' => $meta['detailedReliefZoom'] ?? null,
                'detailedReliefLayers' => $meta['detailedReliefLayers'] ?? [],
            ]);
            if ($payload === false || file_put_contents($tmpMeta, $payload, LOCK_EX) !== strlen($payload)) { return null; }
            if (is_int($owner)) {
                @chown($tmpPng, $owner);
                @chown($tmpPgw, $owner);
                @chown($tmpMeta, $owner);
            }
            // Publish .png and .pgw before .json so a reader never sees metadata without its raster files.
            if (!rename($tmpPng, $base.'.png')) { return null; }
            $tmpPng = null;
            if (!rename($tmpPgw, $base.'.pgw')) { return null; }
            $tmpPgw = null;
            if (!rename($tmpMeta, $base.'.json')) { return null; }
            $tmpMeta = null;
            $this->trim();
            return $base.'.png';
        } catch (\Throwable $e) {
            error_log('Basemap cache write failed: '.$e->getMessage());
            return null;
        } finally {
            foreach ([$tmpPng, $tmpPgw, $tmpMeta] as $path) {
                if (is_string($path) && is_file($path)) { @unlink($path); }
            }
        }
    }

    /** Keep the basemap cache under its byte budget, evicting least-recently-used entries older than 60s. */
    public function trim(): void
    {
        $lockPath = $this->directory.'/.trim';
        $owner = @fileowner($this->directory);
        $lock = @fopen($lockPath, 'c+');
        if (!$lock) { return; }
        if (is_int($owner)) { @chown($lockPath, $owner); }
        try {
            if (!flock($lock, LOCK_EX | LOCK_NB)) { return; }
            if ((int)stream_get_contents($lock) > time() - self::PROTECT_SECONDS) { return; }
            ftruncate($lock, 0); rewind($lock); fwrite($lock, (string)time());
            $now = time();
            foreach (glob($this->directory.'/??/*.tmp.*') ?: [] as $tmp) {
                if (!is_link($tmp) && is_file($tmp) && (@filemtime($tmp) ?: 0) < $now - self::PROTECT_SECONDS) { @unlink($tmp); }
            }
            $entries = [];
            $total = 0;
            foreach (glob($this->directory.'/??/*.json') ?: [] as $metaPath) {
                if (is_link($metaPath) || !is_file($metaPath)) { continue; }
                $base = substr($metaPath, 0, -5);
                $size = (int)@filesize($metaPath) + (int)@filesize($base.'.png') + (int)@filesize($base.'.pgw');
                $mtime = @filemtime($metaPath) ?: 0;
                $entries[$base] = [$mtime, $size];
                $total += $size;
            }
            if ($total <= (int)($this->budget * 0.8)) {
                // Still expire entries past 2x lifetime so abandoned version keys clear out cleanly.
                foreach ($entries as $base => [$mtime, ]) {
                    if ($mtime < $now - 2 * $this->lifetime) {
                        @unlink($base.'.json'); @unlink($base.'.png'); @unlink($base.'.pgw');
                    }
                }
                return;
            }
            uasort($entries, static fn(array $a, array $b): int => $a[0] <=> $b[0]);
            foreach ($entries as $base => [$mtime, $size]) {
                if ($total <= (int)($this->budget * 0.8) && $mtime >= $now - 2 * $this->lifetime) { break; }
                // Never evict an entry touched within the last 60s while another worker may be drawing from it.
                if ($mtime >= $now - self::PROTECT_SECONDS) { continue; }
                @unlink($base.'.json');
                @unlink($base.'.png');
                @unlink($base.'.pgw');
                $total -= $size;
            }
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    private function basePath(string $key): string
    {
        if (!preg_match('/^[0-9a-f]{64}$/D', $key)) { throw new \InvalidArgumentException('Invalid basemap cache key.'); }
        return $this->directory.'/'.substr($key, 0, 2).'/'.$key;
    }
}

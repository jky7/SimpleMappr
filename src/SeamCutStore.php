<?php
namespace SimpleMappr;

/**
 * Disposable store of map layers that are already cut along a Lambert seam.
 *
 * Cutting takes longer than drawing the rest of the map, and its result depends only on the dataset, the seam and the libraries.
 * The store never fails a render: without a stored cut, the caller cuts while drawing.
 */
final class SeamCutStore
{
    private const DIRECTORY = '/var/cache/simplemappr-seam';
    private const BUDGET = 1073741824;
    /** GDAL and GEOS do the cutting, so another version of either makes new cuts. */
    private const PACKAGES = '/usr/local/share/simplemappr-packages.tsv';
    /** All attributes stay, because region filters use them. UTF-8 is what a live cut returns. */
    private const FORMAT = ['-f', 'ESRI Shapefile', '-lco', 'ENCODING=UTF-8', '-lco', 'SPATIAL_INDEX=YES'];
    private static ?string $packagesHash = null;
    /** The largest dataset, ecoregions, takes about ten seconds. */
    private const BUILD_SECONDS = 60;
    /** Wait this long before retrying a cut that could not be stored. */
    private const RETRY = 3600;

    /** @var resource[] Shared locks on the cuts this map draws, so no other request evicts them meanwhile. */
    private array $held = [];

    public function __construct(private string $directory = self::DIRECTORY, private int $budget = self::BUDGET) {}

    /** Shapefile holding layer "cut" of an OGR VRT over $source, built on first use, or null to cut while drawing. */
    public function path(string $source, string $vrt): ?string
    {
        if (!is_dir($this->directory) || !is_writable($this->directory)) { return null; }
        self::$packagesHash ??= (string)@md5_file(self::PACKAGES);
        $entry = $this->directory.'/'.hash('sha256', implode('|', [$vrt, @filemtime($source), @filesize($source), self::$packagesHash, ...self::FORMAT]));
        if ($path = $this->hold($entry)) { return $path; }
        clearstatcache();
        if ((@filemtime($entry.'.failed') ?: 0) > time() - self::RETRY) { return null; }
        // One build at a time, so a burst of new maps cannot occupy every CPU. The others cut while drawing.
        $lock = fopen($this->directory, 'r');
        if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) { return null; }
        try {
            if ($path = $this->hold($entry)) { return $path; }
            array_map(self::remove(...), glob($this->directory.'/.partial-*') ?: []);
            if (!$this->makeRoom((int)array_sum(array_map('filesize', glob(preg_replace('/\.shp$/', '', $source).'.{shp,shx,dbf}', GLOB_BRACE) ?: [])))) { return null; }
            $partial = $this->partial();
            // Checks run as root must not leave cuts that the web server cannot use or evict.
            if (mkdir($partial, 0700) && chown($partial, fileowner($this->directory)) && self::build($vrt, $partial) && rename($partial, $entry)) { return $this->hold($entry); }
            self::remove($partial);
            touch($entry.'.failed');
            error_log('A Lambert seam cut could not be stored for '.basename($source).'.');
            return null;
        } finally { fclose($lock); }
    }

    /** Lock a stored cut until this object is gone. Null when there is none, or it is being evicted. */
    private function hold(string $entry): ?string
    {
        $path = $entry.'/cut.shp';
        $file = @fopen($path, 'r');
        if (!$file || !flock($file, LOCK_SH | LOCK_NB)) { return null; }
        clearstatcache();
        // Eviction moves the cut away under an exclusive lock, so a path that is still here stays here.
        if (!is_file($path)) { return null; }
        @touch($path);
        $this->held[] = $file;
        return $path;
    }

    private static function build(string $vrt, string $directory): bool
    {
        $null = ['file', '/dev/null', 'a'];
        $process = proc_open(['timeout', '-k', '1', (string)self::BUILD_SECONDS, 'ogr2ogr', ...self::FORMAT, $directory.'/cut.shp', $vrt, 'cut'], [['file', '/dev/null', 'r'], $null, $null], $pipes);
        return is_resource($process) && proc_close($process) === 0 && self::complete($directory.'/cut');
    }

    /** ogr2ogr can report success after a full disk cut a file short, so compare the sizes the headers promise. */
    private static function complete(string $base): bool
    {
        clearstatcache();
        [$shp, $shx, $dbf] = array_map(static fn($type) => (string)@file_get_contents($base.'.'.$type, false, null, 0, 32), ['shp', 'shx', 'dbf']);
        if (strlen($shp) < 32 || strlen($shx) < 32 || strlen($dbf) < 32) { return false; }
        $words = static fn(string $header) => unpack('N', $header, 24)[1] * 2;
        ['rows' => $rows, 'header' => $header, 'row' => $row] = unpack('Vrows/vheader/vrow', $dbf, 4);
        return filesize($base.'.shp') === $words($shp) && filesize($base.'.shx') === $words($shx)
            && $words($shx) === 100 + 8 * $rows && filesize($base.'.dbf') >= $header + $rows * $row;
    }

    /** Drop the least recently used cuts until $bytes more fit, leaving any that a map is drawing. */
    private function makeRoom(int $bytes): bool
    {
        $entries = [];
        $total = $bytes;
        foreach (glob($this->directory.'/*', GLOB_ONLYDIR) ?: [] as $entry) {
            $size = array_sum(array_map('filesize', glob($entry.'/*') ?: []));
            $entries[] = [@filemtime($entry.'/cut.shp') ?: 0, $size, $entry];
            $total += $size;
        }
        sort($entries);
        foreach ($entries as [, $size, $entry]) {
            if ($total <= $this->budget) { break; }
            $file = @fopen($entry.'/cut.shp', 'r');
            if ($file && !flock($file, LOCK_EX | LOCK_NB)) { continue; }
            // Move it first: a cut must never be found half deleted.
            $partial = $this->partial();
            if (rename($entry, $partial)) { self::remove($partial); $total -= $size; }
        }
        return $total <= $this->budget && disk_free_space($this->directory) > 2 * $bytes;
    }

    private function partial(): string { return $this->directory.'/.partial-'.bin2hex(random_bytes(8)); }

    private static function remove(string $entry): void
    {
        foreach (glob($entry.'/*') ?: [] as $path) { @unlink($path); }
        @rmdir($entry);
    }
}

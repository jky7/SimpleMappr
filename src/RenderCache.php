<?php
namespace SimpleMappr;

/**
 * Disposable cache of finished map previews keyed by the full request.
 *
 * The cache holds image bytes only. Every hit is copied into a fresh TemporaryImage, so guest and
 * owner previews keep their own random names and access rules. A write failure never fails a render.
 */
final class RenderCache
{
    private const DIRECTORY = '/var/cache/simplemappr-render';
    private const LIFETIME = 604800; // 7 days; version() invalidates automatically on code/data/config changes.
    private const BUDGET = 536870912; // 512 MiB
    private const FIELDS = ['mapOutputImage', 'legend_url', 'scalebar_url'];

    public static function enabled(): bool
    {
        return getenv('SIMPLEMAPPR_RENDER_CACHE') !== '0' && is_dir(self::DIRECTORY) && is_writable(self::DIRECTORY);
    }

    /** Null when the request is not a JSON preview render or cannot be keyed. */
    public static function key(object $request): ?string
    {
        if (!empty($request->download) || !in_array($request->output ?? 'png', ['png', 'pnga', 'jpg'], true)) { return null; }
        // Request defaults seed file_name/download_token randomly; inline_preview/prefer_fast_relief are transport hints
        // (interim fast-overview responses are never cached, so completed renders are shared across both editors).
        $fields = array_diff_key((array)$request, ['file_name' => 1, 'download_token' => 1, 'inline_preview' => 1, 'prefer_fast_relief' => 1]);
        if (array_key_exists('preview_scale', $fields)) {
            $scale = round((float)$fields['preview_scale'], 2);
            if ($scale <= 1.005) { unset($fields['preview_scale']); }
            else { $fields['preview_scale'] = sprintf('%.2F', min(2.0, $scale)); }
        }
        $encoded = json_encode([self::version(), SiteUrl::base(), MAPPR_URL, $fields]);
        return $encoded === false ? null : hash('sha256', $encoded);
    }

    public static function fetch(string $key): ?array
    {
        $raw = @file_get_contents(self::path($key).'.json');
        $entry = $raw === false ? null : json_decode($raw, true);
        if (!is_array($entry) || !is_array($entry['output'] ?? null) || !is_array($entry['files'] ?? null) || ($entry['created'] ?? 0) < time() - self::LIFETIME) { return null; }
        $touch = (@filemtime(self::path($key).'.json') ?: 0) < time() - 30;
        foreach ($entry['files'] as $field => $extension) {
            $path = self::path($key).'.'.$field.'.'.$extension;
            if (!in_array($field, self::FIELDS, true) || !in_array($extension, ['png', 'jpg'], true) || !is_file($path)) { return null; }
            if ($touch) { @touch($path); }
        }
        if ($touch) { @touch(self::path($key).'.json'); }
        return $entry;
    }

    public static function materialize(string $key, array $entry): array
    {
        $output = $entry['output'];
        foreach ($entry['files'] as $field => $extension) {
            $output[$field] = TemporaryImage::writeFile(self::path($key).'.'.$field.'.'.$extension, $extension)['url'];
        }
        return $output;
    }

    /** Materialize a cached preview directly into memory for single-round-trip inline delivery without temp files. */
    public static function materializeInline(string $key, array $entry): ?array
    {
        $output = $entry['output'];
        $imageBytes = null;
        $imageMime = null;
        foreach ($entry['files'] as $field => $extension) {
            $bytes = @file_get_contents(self::path($key).'.'.$field.'.'.$extension);
            if (!is_string($bytes) || $bytes === '') { return null; }
            $mime = str_starts_with($bytes, "\xff\xd8") ? 'image/jpeg' : 'image/png';
            if ($field === 'mapOutputImage') {
                $imageBytes = $bytes;
                $imageMime = $mime;
                $output[$field] = '';
            } else {
                $output[$field] = 'data:'.$mime.';base64,'.base64_encode($bytes);
            }
        }
        if ($imageBytes === null || $imageMime === null) { return null; }
        $output['mime'] = $imageMime;
        return ['meta' => $output, 'bytes' => $imageBytes];
    }

    /** Store an inline preview directly from in-memory bytes so both editors share the same cache entries. */
    public static function storeBytes(string $key, array $output, string $imageBytes, ?string $legendBytes = null, ?string $scalebarBytes = null): void
    {
        try {
            $blobs = ['mapOutputImage' => $imageBytes];
            if (is_string($legendBytes) && $legendBytes !== '') { $blobs['legend_url'] = $legendBytes; }
            if (is_string($scalebarBytes) && $scalebarBytes !== '') { $blobs['scalebar_url'] = $scalebarBytes; }
            $files = [];
            $directory = dirname(self::path($key));
            $owner = @fileowner(self::DIRECTORY);
            if (!is_dir($directory)) {
                if (!mkdir($directory, 0700, true) && !is_dir($directory)) { return; }
                if (is_int($owner)) { @chown($directory, $owner); }
            }
            $nonce = bin2hex(random_bytes(8));
            foreach ($blobs as $field => $bytes) {
                $extension = str_starts_with($bytes, "\xff\xd8") ? 'jpg' : 'png';
                $target = self::path($key).'.'.$field.'.'.$extension;
                $tmp = $target.'.tmp.'.$nonce;
                if (file_put_contents($tmp, $bytes, LOCK_EX) !== strlen($bytes)) { @unlink($tmp); return; }
                if (is_int($owner)) { @chown($tmp, $owner); }
                if (!rename($tmp, $target)) { @unlink($tmp); return; }
                $files[$field] = $extension;
                $output[$field] = null;
            }
            unset($output['mime'], $output['detailed_pending']);
            $meta = self::path($key).'.json';
            $tmpMeta = $meta.'.tmp.'.$nonce;
            $payload = json_encode(['created' => time(), 'output' => $output, 'files' => $files]);
            if ($payload === false || file_put_contents($tmpMeta, $payload, LOCK_EX) !== strlen($payload)) { @unlink($tmpMeta); return; }
            if (is_int($owner)) { @chown($tmpMeta, $owner); }
            if (!rename($tmpMeta, $meta)) { @unlink($tmpMeta); return; }
            self::trim();
        } catch (\Throwable $e) {
            error_log('Render cache write failed: '.$e->getMessage());
        }
    }

    public static function store(string $key, array $output): void
    {
        try {
            $files = [];
            $directory = dirname(self::path($key));
            $owner = @fileowner(self::DIRECTORY);
            if (!is_dir($directory)) {
                if (!mkdir($directory, 0700, true) && !is_dir($directory)) { return; }
                if (is_int($owner)) { @chown($directory, $owner); }
            }
            foreach (self::FIELDS as $field) {
                if (empty($output[$field])) { continue; }
                $source = TemporaryImage::written()[$output[$field]] ?? null;
                $extension = $source === null ? '' : strtolower(pathinfo($source, PATHINFO_EXTENSION));
                if (!in_array($extension, ['png', 'jpg'], true)) { return; }
                $target = self::path($key).'.'.$field.'.'.$extension;
                if (!copy($source, $target.'.tmp')) { return; }
                if (is_int($owner)) { @chown($target.'.tmp', $owner); }
                if (!rename($target.'.tmp', $target)) { return; }
                $files[$field] = $extension;
                $output[$field] = null;
            }
            $meta = self::path($key).'.json';
            file_put_contents($meta.'.tmp', json_encode(['created' => time(), 'output' => $output, 'files' => $files]));
            if (is_int($owner)) { @chown($meta.'.tmp', $owner); }
            rename($meta.'.tmp', $meta);
            self::trim();
        } catch (\Throwable $e) {
            error_log('Render cache write failed: '.$e->getMessage());
        }
    }

    /** Keep the cache under its byte budget, dropping the least recently used entries first. */
    public static function trim(): void
    {
        $lockPath = self::DIRECTORY.'/.trim';
        $owner = @fileowner(self::DIRECTORY);
        $lock = fopen($lockPath, 'c+');
        if (!$lock) { return; }
        if (is_int($owner)) { @chown($lockPath, $owner); }
        if (!flock($lock, LOCK_EX | LOCK_NB)) { fclose($lock); return; }
        if ((int)stream_get_contents($lock) > time() - 60) { fclose($lock); return; }
        ftruncate($lock, 0); rewind($lock); fwrite($lock, (string)time());
        $files = [];
        $total = 0;
        foreach (glob(self::DIRECTORY.'/??/*') ?: [] as $path) {
            if (!is_file($path) || is_link($path)) { continue; }
            $files[$path] = [filemtime($path), filesize($path)];
            $total += $files[$path][1];
        }
        asort($files);
        foreach ($files as $path => [$modified, $size]) {
            if ($total <= self::BUDGET * 0.8 && $modified >= time() - 2 * self::LIFETIME) { break; }
            unlink($path);
            $total -= $size;
        }
        fclose($lock);
    }

    private static function path(string $key): string
    {
        if (!preg_match('/^[0-9a-f]{64}$/D', $key)) { throw new \InvalidArgumentException('Invalid render cache key.'); }
        return self::DIRECTORY.'/'.substr($key, 0, 2).'/'.$key;
    }

    /** Changes with the code, configuration, datasets and feature flags that shape a render. */
    public static function version(): string
    {
        static $version = null;
        if ($version !== null) { return $version; }
        $stamp = static function (string $directory): string {
            $parts = [];
            foreach (glob($directory.'/*') ?: [] as $path) { $parts[] = basename($path).':'.filemtime($path).':'.(is_file($path) ? filesize($path) : 0); }
            return implode(',', $parts);
        };
        $directories = [ROOT.'/src', ROOT.'/src/Mappr', ROOT.'/src/Mappr/Application', ROOT.'/config', ROOT.'/mapserver', ROOT.'/mapserver/maps'];
        return $version = hash('sha256', implode('|', array_merge([getenv('SIMPLEMAPPR_ASSET_PROFILE') ?: '', getenv('SIMPLEMAPPR_DETAILED_RELIEF') ?: '', RenderedImage::hasPreviewEncoder() ? 'enc1' : 'enc0'], array_map($stamp, $directories))));
    }
}

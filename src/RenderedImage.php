<?php
namespace SimpleMappr;

final class RenderedImage
{
    public const PREVIEW_ENCODER = '/usr/local/bin/simplemappr-encode-preview';
    public const PREVIEW_JPEG_QUALITY = 92;
    private const MAX_PREVIEW_JPEG_BYTES = 16777216; // 16 MiB
    private const ENCODE_TIMEOUT_SECONDS = 10.0;

    public static function hasPreviewEncoder(): bool
    {
        return is_file(self::PREVIEW_ENCODER) && is_executable(self::PREVIEW_ENCODER);
    }

    public static function bytes(\imageObj $image, \mapObj $map, string $format): string
    {
        if ($format !== 'tif') { return $image->getBytes(); }
        $path = tempnam(sys_get_temp_dir(), 'simplemappr-export-');
        if ($path === false) { throw new \RuntimeException('Export storage is unavailable.'); }
        try {
            $image->save($path, $map);
            $bytes = file_get_contents($path);
            if ($bytes === false) { throw new \RuntimeException('The export could not be read.'); }
            return $bytes;
        } finally { unlink($path); }
    }

    /**
     * Produce interactive preview bytes, encoding raster-background previews to crisp 4:4:4 JPEG
     * via the streaming C encoder when requested and available, with transparent lossless PNG fallback.
     */
    public static function previewBytes(\imageObj $image, \mapObj $map, string $format, bool $fastJpeg444 = false, ?string $directPngPath = null): string
    {
        if ($fastJpeg444 && $format === 'png' && self::hasPreviewEncoder()) {
            if ($directPngPath !== null) {
                $jpeg = self::encodePreviewJpeg444FromFile($directPngPath);
                if ($jpeg !== null) { return $jpeg; }
            } else {
                $path = tempnam(sys_get_temp_dir(), 'simplemappr-preview-');
                if ($path !== false) {
                    try {
                        $image->save($path, $map);
                        $jpeg = self::encodePreviewJpeg444FromFile($path);
                        if ($jpeg !== null) { return $jpeg; }
                    } finally {
                        @unlink($path);
                    }
                }
            }
        }
        return self::bytes($image, $map, $format);
    }

    /** Encode an existing PNG file on disk into a 4:4:4 JPEG via stdin->stdout C helper, or null on failure. */
    public static function encodePreviewJpeg444FromFile(string $pngPath, int $quality = self::PREVIEW_JPEG_QUALITY): ?string
    {
        if (!self::hasPreviewEncoder() || is_link($pngPath) || !is_file($pngPath)) { return null; }
        $quality = max(60, min(100, $quality));
        $process = @proc_open(
            [self::PREVIEW_ENCODER, (string)$quality],
            [0 => ['file', $pngPath, 'r'], 1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'a']],
            $pipes
        );
        if (!is_resource($process)) { return null; }
        stream_set_blocking($pipes[1], false);
        $deadline = hrtime(true) / 1e9 + self::ENCODE_TIMEOUT_SECONDS;
        $out = '';
        $eof = false;
        try {
            while (!$eof) {
                $remaining = $deadline - hrtime(true) / 1e9;
                if ($remaining <= 0.0) { return null; }
                $read = [$pipes[1]];
                $write = null;
                $except = null;
                $wait = min(0.2, $remaining);
                $sec = (int)floor($wait);
                $usec = (int)(($wait - $sec) * 1e6);
                $ready = @stream_select($read, $write, $except, $sec, $usec);
                if ($ready === false) { usleep(1000); continue; }
                if ($read) {
                    $chunk = @fread($pipes[1], 65536);
                    if (is_string($chunk) && $chunk !== '') {
                        if (strlen($out) + strlen($chunk) > self::MAX_PREVIEW_JPEG_BYTES) { return null; }
                        $out .= $chunk;
                    } elseif ($chunk === false || feof($pipes[1])) {
                        $eof = true;
                    }
                }
            }
            fclose($pipes[1]);
            unset($pipes[1]);
            while (proc_get_status($process)['running']) {
                if (hrtime(true) / 1e9 >= $deadline) { return null; }
                usleep(2000);
            }
            $code = proc_close($process);
            $process = null;
            if ($code !== 0 || strlen($out) < 4 || !str_starts_with($out, "\xff\xd8\xff") || !str_ends_with($out, "\xff\xd9")) {
                return null;
            }
            return $out;
        } finally {
            if (is_resource($pipes[1] ?? null)) { fclose($pipes[1]); }
            if (is_resource($process)) { proc_terminate($process, 9); proc_close($process); }
        }
    }
}

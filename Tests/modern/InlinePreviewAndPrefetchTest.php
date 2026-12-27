<?php
use PHPUnit\Framework\TestCase;
use SimpleMappr\DetailedRelief;
use SimpleMappr\Mappr\Mappr;
use SimpleMappr\ReliefTileCache;
use SimpleMappr\RenderCache;

final class InlinePreviewAndPrefetchTest extends TestCase
{
    private function post(array $data): array
    {
        $base = rtrim(getenv('SIMPLEMAPPR_TEST_URL') ?: 'http://127.0.0.1', '/');
        $headers = [];
        $ch = curl_init($base.'/application.json');
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => http_build_query($data),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 30,
            CURLOPT_HEADERFUNCTION => static function ($h, $line) use (&$headers) { $headers[] = $line; return strlen($line); },
        ]);
        $body = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $type = (string)curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
        curl_close($ch);
        return [$code, $type, $body, implode('', $headers)];
    }

    private function get(string $path): array
    {
        $base = rtrim(getenv('SIMPLEMAPPR_TEST_URL') ?: 'http://127.0.0.1', '/');
        $url = str_starts_with($path, 'http') ? $path : $base.$path;
        $ch = curl_init($url);
        curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 20]);
        $body = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_close($ch);
        return [$code, $body];
    }

    /** Decode [uint32_be json_len][JSON][raw image bytes]. */
    private function decodeInline(string $body): array
    {
        self::assertGreaterThan(8, strlen($body));
        $len = unpack('Nlen', substr($body, 0, 4))['len'];
        self::assertGreaterThan(2, $len);
        self::assertLessThan(strlen($body) - 4, $len);
        $meta = json_decode(substr($body, 4, $len), true, 512, JSON_THROW_ON_ERROR);
        $image = substr($body, 4 + $len);
        return [$meta, $image];
    }

    public function testInlinePreviewMatchesJsonPreviewByteForByteAndSharesRenderCache(): void
    {
        $uniqueLat = round(12 + (mt_rand(1, 4000) / 1000), 4);
        $doc = [
            'width' => 600, 'height' => 300, 'bbox_map' => '-180,-90,180,90',
            'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
            'layers' => ['countries' => 'on'], 'output' => 'png',
            'coords' => [['title' => 'Sample', 'data' => $uniqueLat.',-75.7', 'shape' => 'circle', 'size' => 10, 'color' => '200 20 20']],
        ];

        // 1. Standard JSON request (classic editor) populates RenderCache.
        [$codeJson, $typeJson, $bodyJson] = $this->post($doc);
        if ($codeJson === 0) { self::markTestSkipped('HTTP test server is not reachable.'); }
        self::assertSame(200, $codeJson, (string)$bodyJson);
        self::assertStringContainsString('application/json', $typeJson);
        $metaJson = json_decode($bodyJson, true, 512, JSON_THROW_ON_ERROR);
        [$imgCode, $imgBytesJson] = $this->get($metaJson['mapOutputImage']);
        self::assertSame(200, $imgCode);

        // 2. Inline binary request for the same map hits the shared RenderCache entry and returns identical bytes.
        [$codeInline, $typeInline, $bodyInline, $hdrsInline] = $this->post($doc + ['inline_preview' => '1']);
        self::assertSame(200, $codeInline);
        self::assertStringContainsString('application/vnd.simplemappr.preview', $typeInline);
        self::assertMatchesRegularExpression('/^Cache-Control:\s*no-store,\s*private/im', $hdrsInline);
        if (RenderCache::enabled()) {
            self::assertMatchesRegularExpression('/^X-Render-Cache:\s*hit\b/im', $hdrsInline);
        }
        [$metaInline, $imgBytesInline] = $this->decodeInline($bodyInline);
        self::assertSame('image/png', $metaInline['mime']);
        self::assertSame($imgBytesJson, $imgBytesInline, 'Inline preview image bytes must match standard JSON preview.');
        self::assertStringStartsWith('data:image/', (string)$metaInline['scalebar_url']);
        self::assertStringStartsWith('data:image/', (string)$metaInline['legend_url']);

        // 3. Inline miss -> stores in RenderCache -> classic JSON request hits it seamlessly.
        $uniqueLat2 = round(22 + (mt_rand(1, 4000) / 1000), 4);
        $doc2 = $doc;
        $doc2['coords'][0]['data'] = $uniqueLat2.',-75.7';
        [$code2, $type2, $body2] = $this->post($doc2 + ['inline_preview' => '1']);
        self::assertSame(200, $code2);
        self::assertStringContainsString('application/vnd.simplemappr.preview', $type2);
        [$meta2, $imgBytes2] = $this->decodeInline($body2);
        self::assertStringStartsWith("\x89PNG\r\n\x1a\n", $imgBytes2);
        self::assertStringStartsWith('data:image/', (string)$meta2['scalebar_url']);

        [$code3, $type3, $body3, $hdrs3] = $this->post($doc2);
        self::assertSame(200, $code3);
        self::assertStringContainsString('application/json', $type3);
        if (RenderCache::enabled()) {
            self::assertMatchesRegularExpression('/^X-Render-Cache:\s*hit\b/im', $hdrs3);
        }
        $meta3 = json_decode($body3, true, 512, JSON_THROW_ON_ERROR);
        [$imgCode3, $imgBytes3] = $this->get($meta3['mapOutputImage']);
        self::assertSame(200, $imgCode3);
        self::assertSame($imgBytes2, $imgBytes3);
    }

    public function testRenderCacheKeyIgnoresTransportHints(): void
    {
        $base = (object)['output' => 'jpg', 'download' => false, 'width' => 900.0, 'bbox_map' => '-10,-10,10,10', 'inline_preview' => false, 'prefer_fast_relief' => false];
        $inline = (object)['output' => 'jpg', 'download' => false, 'width' => 900.0, 'bbox_map' => '-10,-10,10,10', 'inline_preview' => true, 'prefer_fast_relief' => true];
        self::assertSame(RenderCache::key($base), RenderCache::key($inline));
    }

    public function testFastReliefReturnsPendingOverviewWhenColdAndFullDetailWhenWarm(): void
    {
        if (!DetailedRelief::enabled() || !isset(Mappr::getShapefileConfig()['reliefgrey'])) {
            self::markTestSkipped('Requires enabled detailed relief and installed grey relief.');
        }
        // Pick a small high-res view in the Pyrenees with a tiny random shift so repeated runs never collide in RenderCache/BasemapCache.
        $dx = mt_rand(1, 50) * 0.0005;
        $west = 0.4 + $dx; $south = 42.55; $east = 0.8 + $dx; $north = 42.75;
        $bbox = sprintf('%.4f,%.4f,%.4f,%.4f', $west, $south, $east, $north);
        $req = [
            'width' => 600, 'height' => 300, 'bbox_map' => $bbox,
            'projection' => 'epsg:4326', 'projection_map' => 'epsg:4326',
            'layers' => ['reliefgrey' => 'on'], 'output' => 'png',
            'inline_preview' => '1', 'prefer_fast_relief' => '1',
        ];
        // Clear matching tiles if writable so we reliably exercise the cold path.
        $R = DetailedRelief::HALF_WORLD;
        $plan = DetailedRelief::plan([
            $west * $R / 180.0, log(tan((90.0 + $south) * M_PI / 360.0)) * $R / M_PI,
            $east * $R / 180.0, log(tan((90.0 + $north) * M_PI / 360.0)) * $R / M_PI,
        ], 600, 300);
        foreach (DetailedRelief::tileNames($plan, 'grey') as $name) {
            $p = DetailedRelief::CACHE.'/'.$name;
            if (is_file($p) && is_writable($p)) { @unlink($p); }
        }

        // Pass 1 (cold + prefer_fast_relief=1): returns crisp overview immediately with detailed_pending=true and does NOT cache it.
        [$code1, $type1, $body1, $hdrs1] = $this->post($req);
        if ($code1 === 0) { self::markTestSkipped('HTTP test server is not reachable.'); }
        self::assertSame(200, $code1);
        self::assertStringContainsString('application/vnd.simplemappr.preview', $type1);
        self::assertDoesNotMatchRegularExpression('/^X-Render-Cache:/im', $hdrs1, 'Interim pending overview must not be stored in RenderCache.');
        [$meta1, $img1] = $this->decodeInline($body1);
        self::assertTrue($meta1['detailed_pending'] ?? false);
        self::assertNull($meta1['relief_source']);
        self::assertStringStartsWith("\x89PNG\r\n\x1a\n", $img1);

        // Pass 2 (without prefer_fast_relief): fetches real NASA GIBS tiles and returns full detailed relief.
        $reqFull = $req;
        unset($reqFull['prefer_fast_relief']);
        [$code2, $type2, $body2] = $this->post($reqFull);
        self::assertSame(200, $code2);
        [$meta2] = $this->decodeInline($body2);
        self::assertArrayNotHasKey('detailed_pending', $meta2);
        self::assertNotNull($meta2['relief_source']);

        // Pass 3 (warm + prefer_fast_relief=1 with a new point so RenderCache misses): serves full hi-res immediately on pass 1!
        $reqWarm = $req + ['coords' => [['title' => 'Pt', 'data' => '42.65,0.6', 'shape' => 'circle', 'size' => 10, 'color' => '200 0 0']]];
        [$code3, , $body3] = $this->post($reqWarm);
        self::assertSame(200, $code3);
        [$meta3] = $this->decodeInline($body3);
        self::assertArrayNotHasKey('detailed_pending', $meta3);
        self::assertNotNull($meta3['relief_source']);
    }

    public function testPrefetchScriptRejectsInvalidArgumentsAndHonorsDisableFlag(): void
    {
        $script = ROOT.'/scripts/prefetch-detailed-relief';
        self::assertFileExists($script);

        $run = static function (array $args, array $env = []) use ($script): int {
            $cmd = array_merge([PHP_BINDIR.'/php', $script], $args);
            $proc = proc_open($cmd, [['file', '/dev/null', 'r'], ['file', '/dev/null', 'w'], ['file', '/dev/null', 'w']], $pipes, null, array_merge($_ENV, $env));
            return proc_close($proc);
        };

        self::assertSame(0, $run(['10', '0', '1', '0', '1', 'grey'], ['SIMPLEMAPPR_RELIEF_PREFETCH' => '0', 'SIMPLEMAPPR_DETAILED_RELIEF' => '1']));
        self::assertNotSame(0, $run(['99', '0', '1', '0', '1', 'grey'], ['SIMPLEMAPPR_RELIEF_PREFETCH' => '1', 'SIMPLEMAPPR_DETAILED_RELIEF' => '1']));
        self::assertNotSame(0, $run(['10', '0', '1', '0', '1', 'landsat'], ['SIMPLEMAPPR_RELIEF_PREFETCH' => '1', 'SIMPLEMAPPR_DETAILED_RELIEF' => '1']));
        self::assertNotSame(0, $run(['10', 'bad', '1', '0', '1', 'grey'], ['SIMPLEMAPPR_RELIEF_PREFETCH' => '1', 'SIMPLEMAPPR_DETAILED_RELIEF' => '1']));
    }
}

<?php

use PHPUnit\Framework\TestCase;

final class CanvasHttpTest extends TestCase
{
    /** @return array{int, string, string, string} status, content type, Location and body */
    private function request(string $path, ?array $form = null, ?string $cookies = null): array
    {
        $location = '';
        $curl = curl_init(rtrim(getenv('SIMPLEMAPPR_TEST_URL') ?: 'http://127.0.0.1', '/').$path);
        curl_setopt_array($curl, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 20, CURLOPT_HEADERFUNCTION => function ($curl, $line) use (&$location) {
            if (stripos($line, 'Location:') === 0) { $location = trim(substr($line, 9)); }
            return strlen($line);
        }]);
        if ($cookies !== null) { curl_setopt_array($curl, [CURLOPT_COOKIEJAR => $cookies, CURLOPT_COOKIEFILE => $cookies]); }
        if ($form !== null) { curl_setopt_array($curl, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => http_build_query($form)]); }
        $body = curl_exec($curl);
        self::assertNotFalse($body, curl_error($curl));
        $result = [curl_getinfo($curl, CURLINFO_RESPONSE_CODE), (string)curl_getinfo($curl, CURLINFO_CONTENT_TYPE), $location, $body];
        unset($curl);
        return $result;
    }

    private function config(string $page): array
    {
        self::assertSame(1, preg_match('#<script type="application/json" id="canvas-config">(.*?)</script>#s', $page, $match));
        return json_decode($match[1], true, 32, JSON_THROW_ON_ERROR);
    }

    public function testTheCanvasPageLoadsItsBuiltFilesInBothLanguages(): void
    {
        foreach (['' => 'en_US', '?locale=fr_FR' => 'fr_FR'] as $query => $locale) {
            [$status, $type, , $page] = $this->request('/beta'.$query);
            self::assertSame(200, $status);
            self::assertStringStartsWith('text/html', $type);
            $config = $this->config($page);
            self::assertSame($locale, $config['locale']);
            self::assertNull($config['user']);
            self::assertSame('guest', $config['storageScope']);
            foreach (['#href="(/public/build/canvas-css\.[0-9a-f]{12}\.css)"#' => 'text/css', '#src="(/public/build/canvas\.[0-9a-f]{12}\.js)"#' => 'javascript'] as $pattern => $kind) {
                self::assertSame(1, preg_match($pattern, $page, $match), $pattern);
                [$status, $type] = $this->request($match[1]);
                self::assertSame(200, $status);
                self::assertStringContainsString($kind, $type);
            }
        }
    }

    /** The server draws layers in the order it receives them, so a different order would give a different picture. */
    public function testBothEditorsOfferTheSameLayersInTheSameOrder(): void
    {
        [, , , $classic] = $this->request('/');
        self::assertGreaterThan(1, preg_match_all('#name="layers\[(\w+)\]"#', $classic, $match));
        [, , , $page] = $this->request('/beta');
        $config = $this->config($page);
        self::assertSame($match[1], [...array_keys($config['layers']), ...array_keys($config['labels']), 'grid']);
    }

    /** The new editor is for people who were given its address, so nothing on the site or in a search engine may lead to it. */
    public function testTheBetaIsReachableOnlyByItsAddress(): void
    {
        foreach (['/', '/?locale=fr_FR', '/login', '/data-credits'] as $path) {
            [$status, , , $page] = $this->request($path);
            self::assertSame(200, $status, $path);
            self::assertDoesNotMatchRegularExpression('#/(?:beta|canvas)\b#', $page, $path);
        }
        $curl = curl_init(rtrim(getenv('SIMPLEMAPPR_TEST_URL') ?: 'http://127.0.0.1', '/').'/beta');
        curl_setopt_array($curl, [CURLOPT_RETURNTRANSFER => true, CURLOPT_HEADER => true, CURLOPT_TIMEOUT => 20]);
        $page = curl_exec($curl);
        self::assertStringContainsString('X-Robots-Tag: noindex, nofollow', $page);
        self::assertStringContainsString('<meta name="robots" content="noindex', $page);
        self::assertSame(404, $this->request('/canvas')[0]);
    }

    /** Someone who has opened the new editor and then uses the classic one stays in the classic one. */
    public function testOnlyTheNewEditorsOwnSignInAndSignOutLeadBackToIt(): void
    {
        $cookies = tempnam(sys_get_temp_dir(), 'canvas-cookies-');
        $back = fn(string $page): string => preg_match('#<p class="card-footer"><a href="([^"]*)"#', $page, $match) ? $match[1] : '';
        try {
            foreach (['/', '/beta'] as $form) {
                foreach ([[], ['editor' => 'beta'], ['editor' => 'https://example.org/'], ['editor' => ['beta']]] as $mark) {
                    [, , , $page] = $this->request($form.'?locale=fr_FR', null, $cookies);
                    $this->request('/beta?locale=fr_FR', null, $cookies);
                    self::assertSame(1, preg_match('#"csrfToken":"([0-9a-f]{64})"#', $page, $match));
                    [$status, , $location] = $this->request('/logout', ['_csrf' => $match[1]] + $mark, $cookies);
                    self::assertSame(303, $status);
                    self::assertSame(($mark['editor'] ?? '') === 'beta' ? '/beta?locale=fr_FR' : '/?locale=fr_FR', preg_replace('#^https?://[^/]+#', '', $location));
                }
            }
            $this->request('/beta', null, $cookies);
            self::assertSame('/', $back($this->request('/login', null, $cookies)[3]));
            self::assertSame('/beta', $back($this->request('/login?editor=beta', null, $cookies)[3]));
            [$status, , $location] = $this->request('/auth/github/callback?state=wrong&code=wrong', null, $cookies);
            self::assertSame(303, $status);
            self::assertStringContainsString('/login', $location);
            self::assertSame('/beta', $back($this->request('/login', null, $cookies)[3]), 'a failed attempt keeps its way back');
            self::assertSame('/', $back($this->request('/login', null, $cookies)[3]), 'the next sign-in starts over');
        } finally {
            unlink($cookies);
        }
    }

    public function testGuestsCannotListSavedMaps(): void
    {
        [$status, , , $body] = $this->request('/usermap.json');
        self::assertContains($status, [401, 403]);
        self::assertStringNotContainsString('"mid"', $body);
    }

    /** Word used to size the figure by its pixels. A request without a printed width, as the classic editor sends, still does. */
    public function testWordPlacesTheFigureAtItsPrintedWidth(): void
    {
        $width = function (array $extra): float {
            [$status, , , $body] = $this->request('/docx', ['width' => 440, 'height' => 373, 'download_factor' => 3, 'output' => 'docx', 'layers' => ['countries' => 'on'], 'file_name' => 'figure'] + $extra);
            self::assertSame(200, $status);
            $file = tempnam(sys_get_temp_dir(), 'docx');
            try {
                file_put_contents($file, $body);
                $zip = new ZipArchive();
                self::assertTrue($zip->open($file));
                self::assertSame(1, preg_match('/width:([\d.]+)pt/', $zip->getFromName('word/document.xml'), $match));
                return (float)$match[1] / 72 * 25.4;
            } finally {
                unlink($file);
            }
        };
        self::assertEqualsWithDelta(85.07, $width(['print_width' => '85.07']), 0.1);
        self::assertEqualsWithDelta(159.2, $width(['print_width' => '300']), 0.2, 'never past the margins');
        self::assertEqualsWithDelta(159.2, $width([]), 0.2);
    }
}

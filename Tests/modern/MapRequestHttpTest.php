<?php

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/** What a real map request draws, from the form fields to the picture. */
final class MapRequestHttpTest extends TestCase
{
    /** @return array{int, string} status and body */
    private function request(string $path, ?array $form = null): array
    {
        $curl = curl_init(rtrim(getenv('SIMPLEMAPPR_TEST_URL') ?: 'http://127.0.0.1', '/').$path);
        curl_setopt_array($curl, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 20]);
        if ($form !== null) { curl_setopt_array($curl, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => http_build_query($form)]); }
        $body = curl_exec($curl);
        self::assertNotFalse($body, curl_error($curl));
        $status = curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
        unset($curl);
        return [$status, $body];
    }

    /** @return array{array, \GdImage} the reply and its picture */
    private function draw(array $document): array
    {
        [$status, $body] = $this->request('/application.json', $document + ['width' => 300, 'height' => 150]);
        self::assertSame(200, $status, $body);
        $reply = json_decode($body, true, 32, JSON_THROW_ON_ERROR);
        [$status, $picture] = $this->request(parse_url($reply['mapOutputImage'], PHP_URL_PATH));
        self::assertSame(200, $status);
        $image = imagecreatefromstring($picture);
        self::assertNotFalse($image);
        return [$reply, $image];
    }

    private function png(array $document): string
    {
        [, $image] = $this->draw($document);
        ob_start(); imagepng($image);
        return ob_get_clean();
    }

    /** Request text used to be squeezed through Windows-1252, which turned these characters into question marks. */
    public function testTypographicSignsReachTheMapThroughARealRequest(): void
    {
        $map = fn(string $place) => $this->png(['bbox_map' => '-120,30,120,60', 'layers' => ['countries' => 'on'], 'coords' => [['title' => 'x', 'data' => $place, 'shape' => 'circle', 'size' => 16, 'color' => '220 0 0']]]);
        $west = $map('45.5, -73.5');
        self::assertNotSame($map('45.5, 73.5'), $west);
        self::assertSame($west, $map("45.5, \u{2212}73.5"), 'minus sign');
        self::assertSame($west, $map('45.5n, 73.5w'), 'lower-case hemispheres');
        self::assertSame($west, $map("45°30\u{2032}00\u{2033}N, 73°30\u{2032}W"), 'minute and second marks');
    }

    public function testLegendsKeepTextFromOtherAlphabets(): void
    {
        $legend = function (string $title): string {
            [, $body] = $this->request('/application.json', ['width' => 300, 'height' => 150, 'layers' => ['countries' => 'on'], 'coords' => [['title' => $title, 'data' => '45,-73', 'shape' => 'circle', 'size' => 10, 'color' => '0 0 0']]]);
            return $this->request(parse_url(json_decode($body, true, 32, JSON_THROW_ON_ERROR)['legend_url'], PHP_URL_PATH))[1];
        };
        self::assertNotSame($legend('??????'), $legend('Ελλάδα'));
        self::assertSame($legend('Montréal'), $legend('MontrÃ©al'), 'a double encoding is still repaired');
    }
}

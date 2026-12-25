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

    private function dark(\GdImage $image): int
    {
        $dark = 0;
        for ($y = 1; $y < imagesy($image) - 1; $y++) {
            for ($x = 1; $x < imagesx($image) - 1; $x++) {
                if (array_sum(array_slice(imagecolorsforindex($image, imagecolorat($image, $x, $y)), 0, 3)) < 380) { $dark++; }
            }
        }
        return $dark;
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

    /** Hatching a line or a point used to crash the PHP process, so the browser got no answer at all. */
    #[DataProvider('drawings')]
    public function testHatchedDrawingsOfEveryKindAreDrawn(string $shape): void
    {
        $document = ['bbox_map' => '-20,-10,20,10', 'layers' => ['countries' => 'on']];
        self::assertNotSame($this->png($document), $this->png($document + ['wkt' => [['title' => 'Hatched', 'data' => $shape, 'color' => '200 0 0', 'border' => 'on', 'hatch' => 'on']]]));
    }

    public static function drawings(): array
    {
        return [
            'polygon' => ['POLYGON((-5 -5,5 -5,5 5,-5 5,-5 -5))'],
            'line' => ['LINESTRING(-15 -5,15 5)'],
            'points' => ['MULTIPOINT(-15 -5,15 5)'],
            'line after a polygon' => ["POLYGON((-5 -5,5 -5,5 5,-5 5,-5 -5))\nLINESTRING(-15 -5,15 5)"],
        ];
    }

    /** Projecting the whole world into these two gave limits that are not numbers, and an empty map. */
    #[DataProvider('projectionsFromTheWorld')]
    public function testChoosingAProjectionFromTheWorldViewShowsAMap(string $projection): void
    {
        [$reply, $image] = $this->draw(['bbox_map' => '-180,-90,180,90', 'projection_map' => 'epsg:4326', 'projection' => $projection, 'layers' => ['countries' => 'on']]);
        $bounds = array_map(floatval(...), explode(',', $reply['rendered_bbox']));
        self::assertCount(4, array_filter($bounds, is_finite(...)));
        self::assertGreaterThan($bounds[0], $bounds[2]);
        self::assertGreaterThan(200, $this->dark($image));
    }

    public static function projectionsFromTheWorld(): array
    {
        return ['Australia Lambert' => ['epsg:3112'], 'World Robinson' => ['epsg:54030']];
    }
}

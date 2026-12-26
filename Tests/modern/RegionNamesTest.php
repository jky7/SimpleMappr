<?php
use PHPUnit\Framework\TestCase;
use SimpleMappr\Mappr\Application\Application;
use SimpleMappr\Mappr\Mappr;
use SimpleMappr\PlaceNames;

final class RegionNamesTest extends TestCase
{
    private const PLACES = [
        'Sudan' => [30, 15], 'South Sudan' => [30, 8], 'Congo' => [15, -1], 'Dem. Rep. Congo' => [23, -3],
        'Somalia' => [43, 3], 'Puntland' => [49.5, 8], 'South Korea' => [128, 36], 'North Korea' => [126.5, 40],
        'Guinea' => [-11, 11], 'Papua New Guinea' => [143, -6], 'Canada' => [-105, 57], 'Mexico' => [-102, 24], 'Australia' => [134, -25],
        'England' => [-1, 52.5], 'Scotland' => [-4, 57], 'Ireland' => [-8, 53], 'Flanders' => [4, 51], 'Iraq' => [43, 32], 'Kurdistan' => [44.5, 36],
        'France' => [2, 47], 'French Guiana' => [-53, 4], 'Guinea-Bissau' => [-15, 12],
        'Kansas' => [-98, 38.5], 'Arkansas' => [-92.5, 35], 'Virginia' => [-78, 37.5],
    ];

    /** The places in PLACES that a region list shades. */
    private function shaded(string $data): array
    {
        $previous = $_REQUEST;
        $_REQUEST = ['width' => 1080, 'height' => 540, 'bbox_map' => '-180,-90,180,90', 'layers' => ['countries' => 'on'], 'download' => 1, 'output' => 'png', 'options' => ['legend' => 0, 'scalebar' => 0], 'watermark' => 0,
            'regions' => [['title' => 'Shaded', 'data' => $data, 'color' => '200 30 30']]];
        try {
            $application = new Application();
            $application->execute();
            $image = imagecreatefromstring($application->createOutput());
        } finally {
            $_REQUEST = $previous;
        }
        return array_keys(array_filter(self::PLACES, static function (array $place) use ($image): bool {
            $color = imagecolorsforindex($image, imagecolorat($image, (int)(($place[0] + 180) * 3), (int)((90 - $place[1]) * 3)));
            return $color['red'] > $color['green'] + 80;
        }));
    }

    public function testACountryNameLeavesCountriesWithLongerNamesAlone(): void
    {
        self::assertSame(['Sudan', 'Congo', 'Guinea'], $this->shaded("sudan, Congo\nGUINEA"));
        self::assertSame(['South Sudan', 'Dem. Rep. Congo', 'Papua New Guinea'], $this->shaded('South Sudan; Dem. Rep. Congo; Papua New Guinea'));
    }

    public function testACountryNameShadesAllItsPartsInThatRegion(): void
    {
        self::assertSame(['England', 'Scotland', 'Flanders'], $this->shaded('United Kingdom, Belgium'));
        self::assertSame(['Somalia', 'Puntland', 'Iraq', 'Kurdistan', 'France'], $this->shaded('Somalia, Iraq, France'));
        self::assertSame(['Scotland', 'Kurdistan', 'French Guiana'], $this->shaded('Scotland, Iraqi Kurdistan, French Guiana'));
    }

    public function testEveryCountryTheAppOffersIsFound(): void
    {
        // The app's list comes from the state data's own country names (scripts/seed-places).
        $states = Mappr::getShapefileConfig()['stateprovinces_polygon']['path'];
        exec('ogr2ogr -f CSV /vsistdout/ '.escapeshellarg($states.'.shp').' -dialect OGRSQL -sql '.escapeshellarg('SELECT DISTINCT admin FROM "'.basename($states).'"'), $offered);
        $offered = array_filter(array_map(static fn(string $line) => trim($line, '"'), array_slice($offered, 1)));
        self::assertGreaterThan(240, count($offered));
        $places = new PlaceNames(Mappr::getShapefileConfig()['countries']['path'], 'GU_A3', ['NAME', 'NAME_LONG', 'GEOUNIT', 'FORMAL_EN'], 'ADMIN', 'SUBREGION');
        self::assertSame([], array_values(array_filter($offered, static fn(string $name) => !$places->exact($name))));
    }

    public function testANameNobodyHasExactlyStillMatchesByItsEnding(): void
    {
        self::assertSame(['South Korea', 'North Korea'], $this->shaded('Korea'));
    }

    public function testAStateNameBesideCodesLeavesLongerNamesAlone(): void
    {
        self::assertSame(['Kansas', 'Virginia'], $this->shaded('Kansas; USA[VA]'));
    }

    public function testACountryNameBesideStateCodesIsShaded(): void
    {
        self::assertSame(['Canada', 'Virginia'], $this->shaded('Canada, USA[VA]'));
    }

    public function testBlankEntriesShadeNothing(): void
    {
        self::assertSame(['Canada', 'Mexico'], $this->shaded("Canada, \nMexico"));
        self::assertSame([], $this->shaded(' , '));
    }
}

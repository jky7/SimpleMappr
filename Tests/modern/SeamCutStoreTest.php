<?php
use PHPUnit\Framework\TestCase;
use SimpleMappr\Mappr\Application\Application;
use SimpleMappr\SeamCutStore;

final class SeamCutStoreTest extends TestCase
{
    private const SOURCE = ROOT.'/mapserver/maps/10m_physical/ne_10m_lakes.shp';
    private string $directory;

    protected function setUp(): void
    {
        $this->directory = sys_get_temp_dir().'/mappr-seam-'.bin2hex(random_bytes(8));
        mkdir($this->directory, 0700);
    }

    protected function tearDown(): void
    {
        foreach (glob($this->directory.'/*') as $entry) {
            if (is_dir($entry)) { array_map('unlink', glob($entry.'/*')); rmdir($entry); } else { unlink($entry); }
        }
        rmdir($this->directory);
    }

    private function vrt(int $east = 181): string
    {
        return '<OGRVRTDataSource><OGRVRTLayer name="cut"><SrcDataSource>'.self::SOURCE.'</SrcDataSource><SrcLayer>ne_10m_lakes</SrcLayer><SrcRegion clip="true">POLYGON((-181 -91,'.$east.' -91,'.$east.' 91,-181 91,-181 -91))</SrcRegion></OGRVRTLayer></OGRVRTDataSource>';
    }

    private function cuts(): array { return glob($this->directory.'/*/cut.shp'); }

    private function map(SeamCutStore $store, array $options): Application
    {
        $previous = $_REQUEST;
        try {
            $_REQUEST = $options + ['width' => 600, 'height' => 300, 'projection' => 'esri:102009', 'projection_map' => 'epsg:4326', 'bbox_map' => '-170,5,-40,85', 'layers' => ['countries' => 'on', 'lakes' => 'on'], 'options' => ['legend' => 0, 'scalebar' => 0]];
            $application = new Application();
            $application->set_seamCuts($store);
            return $application->execute();
        } finally { $_REQUEST = $previous; }
    }

    public function testStoredCutsDrawExactlyWhatLiveCutsDraw(): void
    {
        $store = new SeamCutStore($this->directory);
        foreach ([[], ['origin' => -150], ['projection' => 'esri:102012', 'bbox_map' => '25,-10,180,80'], ['output' => 'svg', 'download' => 1]] as $options) {
            $live = $this->map(new SeamCutStore($this->directory.'/absent'), $options);
            self::assertSame(MS_OGR, $live->get_map_obj()->getLayerByName('countries')->connectiontype);
            foreach (['built', 'reused'] as $state) {
                $stored = $this->map($store, $options);
                $layer = $stored->get_map_obj()->getLayerByName('countries');
                self::assertSame(MS_SHAPEFILE, $layer->connectiontype);
                self::assertStringStartsWith($this->directory, $layer->data);
                self::assertSame($live->get_image()->getBytes(), $stored->get_image()->getBytes(), $state.' '.json_encode($options));
            }
        }
        // countries and lakes at three centres (base is omitted when countries is on); the SVG reuses the first.
        self::assertCount(6, $this->cuts());
    }

    /** Region layers filter on attributes that no other layer uses, so a cut without them fails the whole map. */
    public function testShadedRegionsDrawTheSameFromAStoredCut(): void
    {
        $region = static fn(string $data) => ['regions' => [['title' => 'Region', 'data' => $data, 'color' => '200 30 30']]];
        foreach (['Canada, Mexico', 'USA[CA|TX|NY]', "Québec\nUSA[MT]", 'Korea'] as $data) {
            $options = $region($data) + (str_contains($data, 'Korea') ? ['projection' => 'esri:102012', 'bbox_map' => '25,-10,180,80'] : []);
            $live = $this->map(new SeamCutStore($this->directory.'/absent'), $options);
            foreach (['built', 'reused'] as $state) {
                $stored = $this->map(new SeamCutStore($this->directory), $options);
                self::assertStringStartsWith($this->directory, $stored->get_map_obj()->getLayerByName('query_layer_0')->data);
                self::assertSame($live->get_image()->getBytes(), $stored->get_image()->getBytes(), $state.' '.$data);
            }
        }
    }

    public function testDropsTheLeastRecentlyUsedCutButNeverOneInUse(): void
    {
        $budget = (int)(array_sum(array_map('filesize', glob(substr(self::SOURCE, 0, -4).'.{shp,shx,dbf}', GLOB_BRACE))) * 1.6);
        $drawing = new SeamCutStore($this->directory, $budget);
        $first = $drawing->path(self::SOURCE, $this->vrt());
        self::assertNotNull($first);
        self::assertNull((new SeamCutStore($this->directory, $budget))->path(self::SOURCE, $this->vrt(179)), 'the first cut is still being drawn');
        self::assertFileExists($first);
        unset($drawing);
        self::assertNotNull((new SeamCutStore($this->directory, $budget))->path(self::SOURCE, $this->vrt(179)));
        clearstatcache();
        self::assertDirectoryDoesNotExist(dirname($first));
        self::assertSame([], glob($this->directory.'/.partial-*'));
    }

    public function testACutShortenedByAFullDiskIsNotComplete(): void
    {
        $base = substr((new SeamCutStore($this->directory))->path(self::SOURCE, $this->vrt()), 0, -4);
        $complete = new ReflectionMethod(SeamCutStore::class, 'complete');
        self::assertTrue($complete->invoke(null, $base));
        foreach (['shp', 'shx', 'dbf'] as $type) {
            $bytes = file_get_contents($base.'.'.$type);
            file_put_contents($base.'.'.$type, substr($bytes, 0, -256));
            self::assertFalse($complete->invoke(null, $base), $type);
            file_put_contents($base.'.'.$type, $bytes);
        }
        self::assertTrue($complete->invoke(null, $base));
    }

    public function testAFailedCutIsNotRetriedAtOnceAndLeavesNothingBehind(): void
    {
        $store = new SeamCutStore($this->directory);
        $previous = ini_set('error_log', '/dev/null');
        try {
            self::assertNull($store->path(self::SOURCE, '<OGRVRTDataSource/>'));
            [$marker] = glob($this->directory.'/*.failed');
            touch($marker, time() - 60);
            clearstatcache();
            self::assertNull($store->path(self::SOURCE, '<OGRVRTDataSource/>'));
            clearstatcache();
            self::assertLessThan(time() - 50, filemtime($marker));
        } finally { ini_set('error_log', $previous); }
        self::assertSame([], $this->cuts());
        self::assertSame([], glob($this->directory.'/.partial-*'));
    }

    /** MapServer's built-in "png" used to be selected instead, so none of our PNG options applied. */
    public function testOurOutputFormatOptionsReachTheRenderer(): void
    {
        foreach (['png' => '3', 'pnga' => '9'] as $output => $compression) {
            $application = $this->map(new SeamCutStore($this->directory), ['output' => $output, 'projection' => 'epsg:4326', 'bbox_map' => '-180,-90,180,90']);
            $format = $application->get_map_obj()->outputformat;
            self::assertSame($output, $format->name);
            self::assertSame($compression, $format->getOption('COMPRESSION', ''));
        }
    }
}

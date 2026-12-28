<?php
use PHPUnit\Framework\TestCase;
use SimpleMappr\DetailedRelief;
use SimpleMappr\RenderedImage;
use SimpleMappr\ReliefTileCache;

final class DetailedReliefTest extends TestCase
{
    public function testLocalViewsGainResolutionWithinTileBudget(): void
    {
        $bounds=[0,0,50000,25000];
        $preview=DetailedRelief::plan($bounds,600,300);
        $download=DetailedRelief::plan($bounds,3000,1500);
        self::assertGreaterThan($preview['zoom'],$download['zoom']);
        self::assertLessThanOrEqual(12,$download['zoom']);
        self::assertLessThanOrEqual(256,count(DetailedRelief::tileNames($download)));
        self::assertNull(DetailedRelief::plan([0,18500000,21000,18521000],600,300));
    }

    public function testAntimeridianTilesWrapWithoutChangingMosaicPlacement(): void
    {
        $plan=DetailedRelief::plan([DetailedRelief::HALF_WORLD-10000,0,DetailedRelief::HALF_WORLD+10000,10000],600,300);
        $tiles=DetailedRelief::tileNames($plan);
        self::assertContains('12-4095-2047.jpeg',$tiles);
        self::assertContains('12-0-2047.jpeg',$tiles);
        self::assertArrayHasKey('4096,2047',$tiles);
    }

    public function testMalformedOrOversizedPlansCannotReachNetwork(): void
    {
        foreach ([['zoom'=>13,'x0'=>0,'x1'=>0,'y0'=>0,'y1'=>0],['zoom'=>12,'x0'=>0,'x1'=>256,'y0'=>0,'y1'=>1],['zoom'=>12,'x0'=>0,'x1'=>0,'y0'=>-1,'y1'=>0]] as $plan) {
            try { DetailedRelief::validatePlan($plan);self::fail('The invalid plan was accepted.'); }
            catch (InvalidArgumentException) { self::assertTrue(true); }
        }
    }

    public function testLandClipsSplitTheAntimeridianAndStayWithinGeographicBounds(): void
    {
        $clips=DetailedRelief::geographicClips(['zoom'=>12,'x0'=>4095,'x1'=>4096,'y0'=>2047,'y1'=>2048]);
        self::assertCount(2,$clips);
        foreach ($clips as [$west,$south,$east,$north]) {
            self::assertGreaterThanOrEqual(-180,$west);self::assertLessThanOrEqual(180,$east);
            self::assertLessThan(0,$south);self::assertGreaterThan(0,$north);
            self::assertEqualsWithDelta(360/4096,$east-$west,1e-10);
        }
        $world=DetailedRelief::geographicClips(['zoom'=>0,'x0'=>0,'x1'=>0,'y0'=>0,'y1'=>0]);
        self::assertCount(1,$world);
        foreach ([-180,-85.05112878,180,85.05112878] as $index=>$value) { self::assertEqualsWithDelta($value,$world[0][$index],1e-8); }
    }

    public function testTileValidationDecodesCompleteRgbJpegs(): void
    {
        $bytes=$this->jpeg();
        self::assertTrue(ReliefTileCache::valid($bytes));
        self::assertFalse(ReliefTileCache::valid(substr($bytes,0,300)));
        self::assertFalse(ReliefTileCache::valid(substr($bytes,0,-2)));
        self::assertFalse(ReliefTileCache::valid(str_repeat('a',ReliefTileCache::MAX_BYTES+1)));
        self::assertFalse(ReliefTileCache::valid('<ServiceException/>'));
        $image=imagecreatetruecolor(10,10);ob_start();imagejpeg($image);$small=ob_get_clean();imagedestroy($image);
        self::assertFalse(ReliefTileCache::valid($small));
    }

    public function testValidatedTilesPublishAtomicallyAndWarmCacheDoesNotFetch(): void
    {
        $directory=sys_get_temp_dir().'/relief-test-'.bin2hex(random_bytes(8));mkdir($directory);
        try {
            $cache=new class extends ReliefTileCache {
                protected function download(array $names,string $directory,array $protected,float $deadline): void {
                    if ($names) { throw new RuntimeException('Unexpected network request.'); }
                }
            };
            $cache->publish($directory,'0-0-0.jpeg',$this->jpeg(),[]);
            $cache->fill(['zoom'=>0,'x0'=>0,'x1'=>0,'y0'=>0,'y1'=>0],$directory);
            self::assertSame([],glob($directory.'/.partial-*'));
            self::assertTrue(ReliefTileCache::valid(file_get_contents($directory.'/0-0-0.jpeg')));
            self::assertTrue(DetailedRelief::emptyTile($directory.'/0-0-0.jpeg'));
        } finally {
            foreach (glob($directory.'/*') as $path) { unlink($path); }
            if (is_file($directory.'/.lock')) { unlink($directory.'/.lock'); }rmdir($directory);
        }
    }

    public function testCachePrunesOldTilesBeforePublishingWithinItsByteBudget(): void
    {
        $directory=sys_get_temp_dir().'/relief-prune-'.bin2hex(random_bytes(8));mkdir($directory);
        try {
            $old=$directory.'/0-0-0.jpeg';$file=fopen($old,'w');ftruncate($file,ReliefTileCache::BUDGET);fclose($file);
            (new ReliefTileCache())->publish($directory,'1-0-0.jpeg',$this->jpeg(),[]);
            self::assertFileDoesNotExist($old);
            self::assertSame(strlen($this->jpeg()),filesize($directory.'/1-0-0.jpeg'));
        } finally { foreach (glob($directory.'/*') as $path) { unlink($path); }rmdir($directory); }
    }

    public function testNativeMosaicKeepsBlackTerrainOpaqueAndEmptyTilesTransparent(): void
    {
        $directory=sys_get_temp_dir().'/relief-alpha-'.bin2hex(random_bytes(8));mkdir($directory);
        try {
            $image=imagecreatetruecolor(256,256);imagesetpixel($image,255,255,imagecolorallocate($image,128,128,128));
            imagejpeg($image,$directory.'/1-0-0.jpeg');imagedestroy($image);
            file_put_contents($directory.'/1-1-0.jpeg',$this->jpeg());
            $plan=['zoom'=>1,'x0'=>0,'x1'=>1,'y0'=>0,'y1'=>0];
            file_put_contents($directory.'/mosaic.vrt',DetailedRelief::mosaic($plan,$directory,hrtime(true)/1e9+5));
            $process=proc_open(['gdal_translate','-q','-of','PNG',$directory.'/mosaic.vrt',$directory.'/mosaic.png'],[['file','/dev/null','r'],['file','/dev/null','a'],['file','/dev/null','a']],$pipes);
            self::assertIsResource($process);self::assertSame(0,proc_close($process));
            $image=imagecreatefrompng($directory.'/mosaic.png');self::assertSame(512,imagesx($image));
            $land=imagecolorsforindex($image,imagecolorat($image,10,10));$empty=imagecolorsforindex($image,imagecolorat($image,300,10));
            self::assertSame(['red'=>0,'green'=>0,'blue'=>0,'alpha'=>0],$land);
            self::assertSame(127,$empty['alpha']);imagedestroy($image);
        } finally { foreach (glob($directory.'/*') as $path) { unlink($path); }rmdir($directory); }
    }

    public function testIndexTilesMustCarryThePublishedKeyUnlessBlank(): void
    {
        self::assertTrue(ReliefTileCache::validIndex($this->indexPng(fn($image)=>imagefilledrectangle($image,0,0,127,255,40))));
        self::assertTrue(ReliefTileCache::validIndex($this->indexPng(null,array_fill(0,256,[0,0,0]))),'Open-ocean tiles are blank whatever their palette.');
        $wrong=array_column(DetailedRelief::colorIndex(),'rgb');$wrong[40]=[1,2,3];
        self::assertFalse(ReliefTileCache::validIndex($this->indexPng(fn($image)=>imagesetpixel($image,0,0,40),$wrong)));
        $image=imagecreatetruecolor(256,256);ob_start();imagepng($image);$truecolor=ob_get_clean();imagedestroy($image);
        self::assertFalse(ReliefTileCache::validIndex($truecolor));
        self::assertFalse(ReliefTileCache::validIndex($this->jpeg()));
        self::assertFalse(ReliefTileCache::validTile('index-0-0-0.png',$this->jpeg()));
        self::assertTrue(ReliefTileCache::validTile('0-0-0.jpeg',$this->jpeg()));
    }

    public function testTintTableLeavesNoDataTransparentAndRampsWithElevation(): void
    {
        $key=DetailedRelief::colorIndex();$table=DetailedRelief::tintTable();
        self::assertCount(256,$table);self::assertTrue($key[0]['nodata']);self::assertSame(0,$table[0][3]);
        $land=array_filter(array_keys($key),fn($index)=>!$key[$index]['nodata']);
        foreach ($land as $index) { self::assertSame(255,$table[$index][3]); }
        usort($land,fn($a,$b)=>$key[$a]['low']<=>$key[$b]['low']);
        self::assertSame(DetailedRelief::TINTS[count(DetailedRelief::TINTS)-1][1],array_slice($table[end($land)],0,3));
        self::assertSame([222,213,199],DetailedRelief::tint(1500));
    }

    public function testTintMosaicPaintsLandFromThePaletteAndSkipsBlankTiles(): void
    {
        $directory=sys_get_temp_dir().'/relief-tint-'.bin2hex(random_bytes(8));mkdir($directory);
        try {
            $plan=['zoom'=>1,'x0'=>0,'x1'=>1,'y0'=>0,'y1'=>0];
            file_put_contents($directory.'/index-1-1-0.png',$this->indexPng());
            self::assertNull(DetailedRelief::tintMosaic(['zoom'=>1,'x0'=>1,'x1'=>1,'y0'=>0,'y1'=>0],$directory,hrtime(true)/1e9+5));
            file_put_contents($directory.'/index-1-0-0.png',$this->indexPng(fn($image)=>imagefilledrectangle($image,0,0,127,255,40)));
            $vrt=DetailedRelief::tintMosaic($plan,$directory,hrtime(true)/1e9+5);
            self::assertStringNotContainsString('index-1-1-0.png',$vrt);
            file_put_contents($directory.'/tint.vrt',$vrt);
            $process=proc_open(['gdal_translate','-q','-of','PNG',$directory.'/tint.vrt',$directory.'/tint.png'],[['file','/dev/null','r'],['file','/dev/null','a'],['file','/dev/null','a']],$pipes);
            self::assertIsResource($process);self::assertSame(0,proc_close($process));
            $image=imagecreatefrompng($directory.'/tint.png');self::assertSame([512,256],[imagesx($image),imagesy($image)]);
            $land=imagecolorsforindex($image,imagecolorat($image,10,10));
            self::assertSame(array_slice(DetailedRelief::tintTable()[40],0,3),[$land['red'],$land['green'],$land['blue']]);self::assertSame(0,$land['alpha']);
            self::assertSame(127,imagecolorsforindex($image,imagecolorat($image,200,10))['alpha']);
            self::assertSame(127,imagecolorsforindex($image,imagecolorat($image,300,10))['alpha']);imagedestroy($image);
        } finally { foreach (glob($directory.'/*') as $path) { unlink($path); }rmdir($directory); }
    }

    public function testWarmCacheServesBothSourcesWithoutFetching(): void
    {
        $directory=sys_get_temp_dir().'/relief-sources-'.bin2hex(random_bytes(8));mkdir($directory);
        try {
            $cache=new class extends ReliefTileCache {
                public array $requested=[];
                protected function download(array $names,string $directory,array $protected,float $deadline): void { $this->requested=$names; }
            };
            $cache->publish($directory,'index-0-0-0.png',$this->indexPng(),[]);
            $cache->fill(['zoom'=>0,'x0'=>0,'x1'=>0,'y0'=>0,'y1'=>0],$directory,['grey','index']);
            self::assertSame(['0-0-0.jpeg'],$cache->requested);
            try { $cache->publish($directory,'index-0-0-0.jpeg',$this->jpeg(),[]);self::fail('A mislabelled tile was published.'); }
            catch (InvalidArgumentException) { self::assertFileDoesNotExist($directory.'/index-0-0-0.jpeg'); }
        } finally {
            foreach (glob($directory.'/*') as $path) { unlink($path); }
            if (is_file($directory.'/.lock')) { unlink($directory.'/.lock'); }rmdir($directory);
        }
    }

    public function testLandsatMosaicSkipsBlankTilesAndHidesNoDataPixels(): void
    {
        $directory=sys_get_temp_dir().'/relief-landsat-'.bin2hex(random_bytes(8));mkdir($directory);
        try {
            $plan=['zoom'=>1,'x0'=>0,'x1'=>1,'y0'=>0,'y1'=>0];
            self::assertSame(['0,0'=>'landsat-1-0-0.jpeg','1,0'=>'landsat-1-1-0.jpeg'],DetailedRelief::tileNames($plan,'landsat'));
            $image=imagecreatetruecolor(256,256);imagefilledrectangle($image,0,0,127,255,imagecolorallocate($image,90,120,60));
            imagejpeg($image,$directory.'/landsat-1-0-0.jpeg',95);imagedestroy($image);
            $image=imagecreatetruecolor(256,256);imagejpeg($image,$directory.'/landsat-1-1-0.jpeg');imagedestroy($image);
            $vrt=DetailedRelief::mosaic($plan,$directory,hrtime(true)/1e9+5,'landsat');
            self::assertStringNotContainsString('landsat-1-1-0.jpeg',$vrt);
            file_put_contents($directory.'/mosaic.vrt',$vrt);
            $process=proc_open(['gdal_translate','-q','-of','PNG',$directory.'/mosaic.vrt',$directory.'/mosaic.png'],[['file','/dev/null','r'],['file','/dev/null','a'],['file','/dev/null','a']],$pipes);
            self::assertIsResource($process);self::assertSame(0,proc_close($process));
            $image=imagecreatefrompng($directory.'/mosaic.png');
            self::assertSame(0,imagecolorsforindex($image,imagecolorat($image,40,40))['alpha']);
            self::assertSame(127,imagecolorsforindex($image,imagecolorat($image,220,40))['alpha'],'Black no-data pixels inside a tile are transparent.');
            self::assertSame(127,imagecolorsforindex($image,imagecolorat($image,300,40))['alpha']);imagedestroy($image);
            (new ReliefTileCache())->publish($directory,'landsat-2-0-0.jpeg',$this->jpeg(),[]);
            self::assertFileExists($directory.'/landsat-2-0-0.jpeg');
        } finally { foreach (glob($directory.'/*') as $path) { unlink($path); }rmdir($directory); }
    }

    public function testCachedTileChecksHeaderSizeTypeAndSymlinks(): void
    {
        $directory=sys_get_temp_dir().'/relief-cached-'.bin2hex(random_bytes(8));mkdir($directory);
        try {
            $jpeg=$directory.'/0-0-0.jpeg';$png=$directory.'/index-0-0-0.png';
            $empty=$directory.'/0-0-1.jpeg';$huge=$directory.'/0-0-2.jpeg';$link=$directory.'/0-0-3.jpeg';
            file_put_contents($jpeg,$this->jpeg());file_put_contents($png,$this->indexPng());
            file_put_contents($empty,'');file_put_contents($huge,str_repeat("\xff\xd8",ReliefTileCache::MAX_BYTES));
            symlink($jpeg,$link);
            self::assertTrue(ReliefTileCache::cachedTile($jpeg,'0-0-0.jpeg'));
            self::assertTrue(ReliefTileCache::cachedTile($png,'index-0-0-0.png'));
            self::assertFalse(ReliefTileCache::cachedTile($jpeg,'index-0-0-0.png'));
            self::assertFalse(ReliefTileCache::cachedTile($png,'0-0-0.jpeg'));
            self::assertFalse(ReliefTileCache::cachedTile($empty,'0-0-1.jpeg'));
            self::assertFalse(ReliefTileCache::cachedTile($huge,'0-0-2.jpeg'));
            self::assertFalse(ReliefTileCache::cachedTile($link,'0-0-3.jpeg'));
            self::assertFalse(ReliefTileCache::cachedTile($directory.'/missing.jpeg','0-0-4.jpeg'));
        } finally {
            foreach (glob($directory.'/*') as $path) { unlink($path); }
            rmdir($directory);
        }
    }

    public function testPreCompositedColourTilesBlendTerrainAndSkipBlankTiles(): void
    {
        $directory=sys_get_temp_dir().'/relief-colour-'.bin2hex(random_bytes(8));mkdir($directory);
        try {
            file_put_contents($directory.'/1-0-0.jpeg',$this->jpeg());
            file_put_contents($directory.'/1-1-0.jpeg',$this->jpeg());
            file_put_contents($directory.'/index-1-0-0.png',$this->indexPng(fn($image)=>imagefilledrectangle($image,0,0,127,255,40)));
            file_put_contents($directory.'/index-1-1-0.png',$this->indexPng());
            $landPng=DetailedRelief::bakeColourTile($directory.'/1-0-0.jpeg',$directory.'/index-1-0-0.png');
            $blankPng=DetailedRelief::bakeColourTile($directory.'/1-1-0.jpeg',$directory.'/index-1-1-0.png');
            self::assertTrue(ReliefTileCache::validColour($landPng));
            self::assertTrue(ReliefTileCache::validColour($blankPng));
            file_put_contents($directory.'/colour-1-0-0.png',$landPng);
            file_put_contents($directory.'/colour-1-1-0.png',$blankPng);
            self::assertTrue(ReliefTileCache::cachedTile($directory.'/colour-1-0-0.png','colour-1-0-0.png'));
            self::assertFalse(DetailedRelief::emptyColourTile($directory.'/colour-1-0-0.png'));
            self::assertTrue(DetailedRelief::emptyColourTile($directory.'/colour-1-1-0.png'));
            $plan=['zoom'=>1,'x0'=>0,'x1'=>1,'y0'=>0,'y1'=>0];
            $vrt=DetailedRelief::colourMosaic($plan,$directory,hrtime(true)/1e9+5);
            self::assertStringContainsString('colour-1-0-0.png',$vrt);
            self::assertStringNotContainsString('colour-1-1-0.png',$vrt);
        } finally {
            foreach (glob($directory.'/*') as $path) { unlink($path); }
            rmdir($directory);
        }
    }

    public function testCompiledTileBakerMatchesPhpPixelForPixelAndRejectsBadInputs(): void
    {
        // Built with SIMPLEMAPPR_NATIVE_HELPERS=0 the helpers must be absent, and the rest of this test covers the PHP fallback.
        $native=getenv('SIMPLEMAPPR_NATIVE_HELPERS')!=='0';
        self::assertSame($native,is_executable(DetailedRelief::BAKER),'The C tile baker must match the build switch.');
        self::assertSame($native,RenderedImage::hasPreviewEncoder(),'The C preview encoder must match the build switch.');
        // Exercise all 256 palette indices (x=0..255) across all 256 grey levels (y=0..255) plus a blank ocean tile.
        $gradGreyImg=imagecreatetruecolor(256,256);
        for ($y=0;$y<256;$y++) {
            $col=imagecolorallocate($gradGreyImg,$y,$y,$y);
            imageline($gradGreyImg,0,$y,255,$y,$col);
        }
        ob_start();imagejpeg($gradGreyImg,null,95);$gradGrey=ob_get_clean();imagedestroy($gradGreyImg);
        $allIndex=$this->indexPng(static function ($image): void {
            for ($y=0;$y<256;$y++) { for ($x=0;$x<256;$x++) { imagesetpixel($image,$x,$y,$x); } }
        });
        $blankIndex=$this->indexPng();

        $pairs=[
            'colour-10-1-1.png'=>[$gradGrey,$allIndex],
            'colour-10-1-2.png'=>[$gradGrey,$blankIndex],
            'colour-10-1-3.png'=>[$this->jpeg(),$allIndex],
            'colour-10-1-4.png'=>[$gradGrey,$allIndex],
        ];
        $cOut=DetailedRelief::bakeColourTileBatch($pairs);
        $phpOut=DetailedRelief::bakeColourTileBatch($pairs,'');
        self::assertSame(array_keys($pairs),array_keys($cOut));
        foreach ($pairs as $name=>$_) {
            self::assertTrue(ReliefTileCache::validColour($cOut[$name]));
            $ci=imagecreatefromstring($cOut[$name]);
            $pi=imagecreatefromstring($phpOut[$name]);
            $diffs=0;
            for ($y=0;$y<256;$y++) {
                for ($x=0;$x<256;$x++) {
                    if (imagecolorat($ci,$x,$y)!==imagecolorat($pi,$x,$y)) { $diffs++; }
                }
            }
            imagedestroy($ci);imagedestroy($pi);
            self::assertSame(0,$diffs,"C baker differed from PHP reference on $name");
        }

        // Blank tile produced by C baker is recognized as emptyColourTile.
        $tmp=tempnam(sys_get_temp_dir(),'cbake');
        try {
            file_put_contents($tmp,$cOut['colour-10-1-2.png']);
            self::assertTrue(DetailedRelief::emptyColourTile($tmp));
        } finally { @unlink($tmp); }

        // Corrupt JPEG and wrong-type (truecolor) index PNG must fail cleanly.
        foreach ([[ 'bad-jpeg', $allIndex ], [ $gradGrey, $cOut['colour-10-1-1.png'] ]] as $bad) {
            try {
                DetailedRelief::bakeColourTileBatch(['colour-10-0-0.png'=>$bad]);
                self::fail('C baker accepted invalid tile input.');
            } catch (RuntimeException $e) {
                self::assertSame(503,$e->getCode());
            }
        }

        // ReliefTileCache::fill(..., ['colour']) bakes missing colour tiles from disk-cached grey+index pairs.
        $dir=sys_get_temp_dir().'/relief-fill-colour-'.bin2hex(random_bytes(8));mkdir($dir);
        try {
            $greyBytes=$gradGrey;$idxBytes=$allIndex;
            $cache=new class($greyBytes,$idxBytes) extends ReliefTileCache {
                public array $requested=[];
                public function __construct(private string $g,private string $i) {}
                protected function download(array $names,string $directory,array $protected,float $deadline): void {
                    $this->requested=$names;
                    foreach ($names as $n) { $this->publish($directory,$n,str_starts_with($n,'index-')?$this->i:$this->g,$protected); }
                }
            };
            $plan=['zoom'=>1,'x0'=>0,'x1'=>1,'y0'=>0,'y1'=>0];
            $cache->fill($plan,$dir,['colour']);
            self::assertCount(4,$cache->requested);
            self::assertTrue(ReliefTileCache::cachedTile($dir.'/colour-1-0-0.png','colour-1-0-0.png'));
            self::assertTrue(ReliefTileCache::cachedTile($dir.'/colour-1-1-0.png','colour-1-1-0.png'));
            self::assertTrue(ReliefTileCache::validColour(file_get_contents($dir.'/colour-1-0-0.png')));
        } finally {
            foreach (glob($dir.'/{*,.*}',GLOB_BRACE) ?: [] as $p) { if (is_file($p) || is_link($p)) { unlink($p); } }
            rmdir($dir);
        }
    }

    /** A 256x256 palette PNG in the published key's colour order, blank (index 0) until $draw paints it. */
    private function indexPng(?callable $draw=null,?array $palette=null): string
    {
        $image=imagecreate(256,256);
        foreach ($palette ?? array_column(DetailedRelief::colorIndex(),'rgb') as [$r,$g,$b]) { imagecolorallocate($image,$r,$g,$b); }
        if ($draw) { $draw($image); }
        ob_start();imagepng($image);$bytes=ob_get_clean();imagedestroy($image);return $bytes;
    }

    private function jpeg(): string
    {
        $image=imagecreatetruecolor(256,256);imagefill($image,0,0,imagecolorallocate($image,88,88,88));
        ob_start();imagejpeg($image);$bytes=ob_get_clean();imagedestroy($image);return $bytes;
    }
}

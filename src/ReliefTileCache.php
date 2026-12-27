<?php
namespace SimpleMappr;

class ReliefTileCache
{
    public const MAX_BYTES=262144;
    public const BUDGET=1073741824;
    public const MAX_CONCURRENT=32;
    private const TILE_PATTERN='/^(?:(?:landsat-)?(?:[0-9]|1[0-2])-[0-9]+-[0-9]+\.jpeg|(?:index|colour)-(?:[0-9]|1[0-2])-[0-9]+-[0-9]+\.png)$/D';
    /** @var array<string, true> */
    private array $keepForBake=[];
    /** @var array<string, string> */
    private array $downloaded=[];

    /** Fast check for an already-published cache file (validated before atomic rename in publish). */
    public static function cachedTile(string $path,string $name): bool
    {
        if (is_link($path) || !is_file($path)) { return false; }
        $size=@filesize($path);
        if (!is_int($size) || $size<=0 || $size>self::MAX_BYTES) { return false; }
        $header=@file_get_contents($path,false,null,0,8);
        if ($header===false) { return false; }
        return str_ends_with($name,'.png')
            ? str_starts_with($header,"\x89PNG\r\n\x1a\n")
            : str_starts_with($header,"\xff\xd8");
    }

    public function fill(array $plan,string $directory=DetailedRelief::CACHE,array $sources=['grey']): void
    {
        DetailedRelief::validatePlan($plan);$deadline=hrtime(true)/1e9+14.5;
        if (!is_dir($directory) || is_link($directory)) { throw new \RuntimeException('Relief cache is unavailable.'); }
        $wantColour=in_array('colour',$sources,true);
        $remoteSources=[];
        foreach (array_unique($sources) as $source) {
            if ($source==='colour') { $remoteSources['grey']=true;$remoteSources['index']=true; }
            else { $remoteSources[$source]=true; }
        }
        $names=[];
        foreach (array_keys($remoteSources) as $source) { array_push($names,...array_values(DetailedRelief::tileNames($plan,$source))); }
        $names=array_values(array_unique($names));
        $protected=$names;
        $colourPairs=[];
        if ($wantColour) {
            $greyTiles=DetailedRelief::tileNames($plan,'grey');
            $indexTiles=DetailedRelief::tileNames($plan,'index');
            foreach ($greyTiles as $pos=>$greyName) {
                $colourName=DetailedRelief::colourTileName($greyName);
                $protected[]=$colourName;
                $colourPairs[$colourName]=[$greyName,$indexTiles[$pos]];
            }
        }
        $missing=[];$staleBefore=time()-3600;
        foreach ($names as $name) {
            $path=$directory.'/'.$name;
            if (self::cachedTile($path,$name)) {
                if ((@filemtime($path) ?: 0)<$staleBefore) { @touch($path); }
            } else {
                $missing[]=$name;
            }
        }
        // Network downloads run without holding the cache lock so concurrent pan/zoom requests do not serialize.
        $this->keepForBake=[];
        $this->downloaded=[];
        if ($wantColour) {
            foreach ($colourPairs as $colourName=>[$greyName,$indexName]) {
                if (!self::cachedTile($directory.'/'.$colourName,$colourName)) {
                    $this->keepForBake[$greyName]=true;$this->keepForBake[$indexName]=true;
                }
            }
        }
        try {
            $this->download($missing,$directory,$protected,$deadline);
            if ($wantColour) {
                $toBake=[];
                foreach ($colourPairs as $colourName=>[$greyName,$indexName]) {
                    $colourPath=$directory.'/'.$colourName;
                    if (self::cachedTile($colourPath,$colourName)) {
                        if ((@filemtime($colourPath) ?: 0)<$staleBefore) { @touch($colourPath); }
                        continue;
                    }
                    $toBake[$colourName]=[$greyName,$indexName];
                }
                if ($toBake) {
                    $inputs=[];$fromDisk=[];
                    foreach ($toBake as $colourName=>[$greyName,$indexName]) {
                        if (isset($this->downloaded[$greyName],$this->downloaded[$indexName])) {
                            $inputs[$colourName]=[$this->downloaded[$greyName],$this->downloaded[$indexName]];
                        } else {
                            $fromDisk[$colourName]=[$greyName,$indexName];
                        }
                    }
                    $this->downloaded=[];
                    if ($fromDisk) {
                        // Read already-cached input grey/index bytes under a brief shared lock so concurrent eviction cannot drop them mid-bake.
                        $inputs+=$this->readPairsLocked($directory,$fromDisk,$deadline);
                    }
                    $baked=DetailedRelief::bakeColourTileBatch($inputs,null,$deadline);
                    foreach (array_chunk($baked,32,true) as $batch) {
                        $this->publishBatch($directory,$batch,$protected,$deadline);
                    }
                }
            }
        } finally {
            $this->keepForBake=[];
            $this->downloaded=[];
        }
    }

    /** @return array<string, array{0: string, 1: string}> */
    private function readPairsLocked(string $directory,array $pairs,float $deadline): array
    {
        $lockPath=$directory.'/.lock';
        $lock=@fopen($lockPath,'r');
        if (!$lock) {
            $lock=@fopen($lockPath,'c');
            if (!$lock) { throw new \RuntimeException('Relief cache is unavailable.'); }
            $owner=@fileowner($directory);
            if (is_int($owner)) { @chown($lockPath,$owner); }
        }
        try {
            while (!flock($lock,LOCK_SH|LOCK_NB)) {
                if (hrtime(true)/1e9>=$deadline) { throw new \RuntimeException('Relief cache is busy.'); }
                usleep(10000);
            }
            $result=[];
            foreach ($pairs as $colourName=>[$greyName,$indexName]) {
                $greyBytes=@file_get_contents($directory.'/'.$greyName);
                $indexBytes=@file_get_contents($directory.'/'.$indexName);
                if (!is_string($greyBytes) || !is_string($indexBytes)) { throw new \RuntimeException('Relief cache changed during bake.'); }
                $result[$colourName]=[$greyBytes,$indexBytes];
            }
            return $result;
        } finally { flock($lock,LOCK_UN);fclose($lock); }
    }

    public static function valid(string $bytes): bool
    {
        if (strlen($bytes)>self::MAX_BYTES || !str_starts_with($bytes,"\xff\xd8") || !str_ends_with($bytes,"\xff\xd9")) { return false; }
        $size=@getimagesizefromstring($bytes);
        if (!$size || $size[0]!==256 || $size[1]!==256 || $size[2]!==IMAGETYPE_JPEG || ($size['channels'] ?? 0)!==3) { return false; }
        $image=@imagecreatefromstring($bytes);
        if (!$image) { return false; }
        imagedestroy($image);return true;
    }

    /** Validate a tile by the kind its name says it is. */
    public static function validTile(string $name,string $bytes): bool
    {
        if (str_starts_with($name,'index-')) { return self::validIndex($bytes); }
        if (str_starts_with($name,'colour-')) { return self::validColour($bytes); }
        return self::valid($bytes);
    }

    /** A pre-composited 256x256 RGBA colour-relief tile baked from grey + index tiles. */
    public static function validColour(string $bytes): bool
    {
        if (strlen($bytes)>self::MAX_BYTES || !str_starts_with($bytes,"\x89PNG\r\n\x1a\n")) { return false; }
        $size=@getimagesizefromstring($bytes);
        return $size && $size[0]===256 && $size[1]===256 && $size[2]===IMAGETYPE_PNG;
    }

    /**
     * An elevation index tile is a 256x256 palette PNG. Land tiles carry the published key's palette in order;
     * open-ocean tiles are blank (every pixel index 0) whatever their palette.
     */
    public static function validIndex(string $bytes): bool
    {
        if (strlen($bytes)>self::MAX_BYTES || !str_starts_with($bytes,"\x89PNG\r\n\x1a\n")) { return false; }
        $size=@getimagesizefromstring($bytes);
        if (!$size || $size[0]!==256 || $size[1]!==256 || $size[2]!==IMAGETYPE_PNG) { return false; }
        $image=@imagecreatefromstring($bytes);
        if (!$image) { return false; }
        try {
            if (imageistruecolor($image) || imagecolorstotal($image)!==256) { return false; }
            $matchesKey=true;
            foreach (DetailedRelief::colorIndex() as $index=>$entry) {
                $colour=imagecolorsforindex($image,$index);
                if ([$colour['red'],$colour['green'],$colour['blue']]!==$entry['rgb']) { $matchesKey=false;break; }
            }
            if ($matchesKey) { return true; }
            for ($y=0;$y<256;$y++) { for ($x=0;$x<256;$x++) { if (imagecolorat($image,$x,$y)!==0) { return false; } } }
            return true;
        } finally { imagedestroy($image); }
    }

    protected function download(array $names,string $directory,array $protected,float $deadline): void
    {
        if (!$names) { return; }
        $multi=curl_multi_init();$active=[];$ready=[];
        if (defined('CURLMOPT_PIPELINING') && defined('CURLPIPE_MULTIPLEX')) {
            curl_multi_setopt($multi,CURLMOPT_PIPELINING,CURLPIPE_MULTIPLEX);
        }
        try {
            while ($names || $active) {
                if (hrtime(true)/1e9>=$deadline) { throw new \RuntimeException('Relief download timed out.'); }
                while ($names && count($active)<self::MAX_CONCURRENT) {
                    $name=array_shift($names);$source=DetailedRelief::SOURCES[str_starts_with($name,'index-')?'index':(str_starts_with($name,'landsat-')?'landsat':'grey')];
                    [$z,$x,$y]=array_map('intval',explode('-',substr(pathinfo($name,PATHINFO_FILENAME),strlen($source['prefix']))));
                    $handle=curl_init($source['url'].'/'.$z.'/'.$y.'/'.$x.'.'.$source['extension']);
                    $state=(object)['name'=>$name,'body'=>'','headers'=>0];
                    $options=[CURLOPT_PROTOCOLS_STR=>'https',CURLOPT_FOLLOWLOCATION=>false,CURLOPT_PROXY=>'',CURLOPT_SSL_VERIFYPEER=>true,CURLOPT_SSL_VERIFYHOST=>2,CURLOPT_CONNECTTIMEOUT_MS=>3000,CURLOPT_TIMEOUT_MS=>max(1,(int)(($deadline-hrtime(true)/1e9)*1000)),CURLOPT_USERAGENT=>'SimpleMappr detailed relief',CURLOPT_HEADERFUNCTION=>static function($handle,string $line) use($state):int{$state->headers+=strlen($line);return $state->headers<=16384?strlen($line):0;},CURLOPT_WRITEFUNCTION=>static function($handle,string $chunk) use($state):int{if(strlen($state->body)+strlen($chunk)>self::MAX_BYTES){return 0;}$state->body.=$chunk;return strlen($chunk);}];
                    if (defined('CURL_HTTP_VERSION_2TLS')) { $options[CURLOPT_HTTP_VERSION]=CURL_HTTP_VERSION_2TLS; }
                    curl_setopt_array($handle,$options);
                    curl_multi_add_handle($multi,$handle);$active[spl_object_id($handle)]=[$handle,$state];
                }
                do { $status=curl_multi_exec($multi,$running); } while ($status===CURLM_CALL_MULTI_PERFORM);
                if ($status!==CURLM_OK) { throw new \RuntimeException('Relief download failed.'); }
                while ($info=curl_multi_info_read($multi)) {
                    $handle=$info['handle'];[, $state]=$active[spl_object_id($handle)];
                    if ($info['result']!==CURLE_OK || curl_getinfo($handle,CURLINFO_RESPONSE_CODE)!==200 || !self::validTile($state->name,$state->body)) { throw new \RuntimeException('Relief source returned an invalid tile.'); }
                    $ready[$state->name]=$state->body;
                    if (isset($this->keepForBake[$state->name])) { $this->downloaded[$state->name]=$state->body; }
                    curl_multi_remove_handle($multi,$handle);unset($active[spl_object_id($handle)]);
                    if (count($ready)>=32) {
                        $this->publishBatch($directory,$ready,$protected,$deadline);
                        $ready=[];
                    }
                }
                if ($active && (!$names || count($active)>=self::MAX_CONCURRENT)) {
                    if (curl_multi_select($multi,0.05)===-1) { usleep(1000); }
                }
            }
            if ($ready) { $this->publishBatch($directory,$ready,$protected,$deadline); }
        } finally { foreach ($active as [$handle]) { curl_multi_remove_handle($multi,$handle); }curl_multi_close($multi); }
    }

    /** Publish a batch of pre-validated tiles under one brief cache lock and at most one eviction scan. */
    private function publishBatch(string $directory,array $tiles,array $protected,float $deadline): void
    {
        $lockPath=$directory.'/.lock';
        $owner=@fileowner($directory);
        $lock=fopen($lockPath,'c');
        if (!$lock) { throw new \RuntimeException('Relief cache is unavailable.'); }
        if (is_int($owner)) { @chown($lockPath,$owner); }
        try {
            while (!flock($lock,LOCK_EX|LOCK_NB)) {
                if (hrtime(true)/1e9>=$deadline) { throw new \RuntimeException('Relief cache is busy.'); }
                usleep(10000);
            }
            $stale=time()-60;
            foreach (glob($directory.'/.partial-*') ?: [] as $path) {
                if (!is_link($path) && (@filemtime($path) ?: 0)<$stale) { @unlink($path); }
            }
            $incoming=0;
            foreach ($tiles as $name=>$bytes) {
                if (!preg_match(self::TILE_PATTERN,$name) || strlen($bytes)===0 || strlen($bytes)>self::MAX_BYTES) { throw new \InvalidArgumentException('Invalid relief tile.'); }
                $incoming+=strlen($bytes);
            }
            $this->pruneFor($directory,$incoming,$protected);
            foreach ($tiles as $name=>$bytes) {
                $temporary=$directory.'/.partial-'.bin2hex(random_bytes(16));
                try {
                    if (file_put_contents($temporary,$bytes,LOCK_EX)!==strlen($bytes)) { throw new \RuntimeException('Relief cache write failed.'); }
                    if (is_int($owner)) { @chown($temporary,$owner); }
                    if (!rename($temporary,$directory.'/'.$name)) { throw new \RuntimeException('Relief cache write failed.'); }
                } finally { if (is_file($temporary)) { @unlink($temporary); } }
            }
        } finally { flock($lock,LOCK_UN);fclose($lock); }
    }

    public function publish(string $directory,string $name,string $bytes,array $protected): void
    {
        if (!preg_match(self::TILE_PATTERN,$name) || !self::validTile($name,$bytes)) { throw new \InvalidArgumentException('Invalid relief tile.'); }
        $this->pruneFor($directory,strlen($bytes),$protected);
        $owner=@fileowner($directory);
        $temporary=$directory.'/.partial-'.bin2hex(random_bytes(16));
        try {
            if (file_put_contents($temporary,$bytes,LOCK_EX)!==strlen($bytes)) { throw new \RuntimeException('Relief cache write failed.'); }
            if (is_int($owner)) { @chown($temporary,$owner); }
            if (!rename($temporary,$directory.'/'.$name)) { throw new \RuntimeException('Relief cache write failed.'); }
        } finally { if (is_file($temporary)) { unlink($temporary); } }
    }

    private function pruneFor(string $directory,int $incoming,array $protected): void
    {
        $files=[];$total=0;
        foreach (array_merge(glob($directory.'/*.jpeg') ?: [],glob($directory.'/*.png') ?: []) as $path) {
            if (is_link($path)) { throw new \RuntimeException('Unsafe relief cache.'); }
            $size=filesize($path);$total+=$size;$files[$path]=[filemtime($path),$size];
        }
        if ($total+$incoming<=self::BUDGET) { return; }
        $protectedSet=array_flip($protected);
        uasort($files,static fn(array $a,array $b): int=>$a[0]<=>$b[0]);
        foreach ($files as $path=>[,$size]) {
            if ($total+$incoming<=self::BUDGET) { break; }
            if (isset($protectedSet[basename($path)])) { continue; }
            $total-=$size;unlink($path);
        }
        if ($total+$incoming>self::BUDGET) { throw new \RuntimeException('Relief cache is full.'); }
    }
}

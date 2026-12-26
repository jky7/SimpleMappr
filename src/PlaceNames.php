<?php
namespace SimpleMappr;

/** Finds the countries or states that a typed place name means. */
final class PlaceNames
{
    /** Names in the app's own list or in current use that the map data has only under another spelling. */
    private const ALIASES = ['cape verde' => 'cabo verde', 'macau s.a.r' => 'macao s.a.r', 'eswatini' => 'swaziland', 'north macedonia' => 'macedonia'];

    private ?array $units = null;

    /**
     * @param string  $path    Shapefile holding the places
     * @param string  $id      Field that identifies one place
     * @param array   $names   Fields that may hold its name
     * @param ?string $country Field naming the country it belongs to
     * @param ?string $region  Field naming the part of the world it lies in
     */
    public function __construct(private string $path, private string $id, private array $names, private ?string $country = null, private ?string $region = null) {}

    /**
     * Ids of the places with exactly this name, or none.
     *
     * The data splits some countries into parts. A country's name means all of them, so Iraq includes Kurdistan and
     * the United Kingdom is its four nations, but not parts elsewhere in the world: France leaves out French Guiana.
     */
    public function exact(string $name): array
    {
        $name = self::plain($name);
        $name = self::ALIASES[$name] ?? $name;
        if ($name === '') { return []; }
        $found = array_filter($this->units(), static fn(array $unit) => in_array($name, $unit['names'], true));
        $country = $name;
        foreach ($found as $unit) { if (self::isMain($unit)) { $country = $unit['country']; } }
        $parts = array_filter($this->units(), static fn(array $unit) => $unit['country'] === $country);
        if ($parts) {
            $main = array_filter($parts, self::isMain(...));
            $found = $main ? array_filter($parts, static fn(array $unit) => $unit['region'] === reset($main)['region']) : $parts;
        }
        return array_map('strval', array_keys($found));
    }

    /** Whether a part carries its country's own name, as Iraq does and Iraqi Kurdistan does not. */
    private static function isMain(array $unit): bool
    {
        return $unit['country'] !== '' && array_intersect([$unit['country'], preg_replace('/^republic of /', '', $unit['country'])], $unit['names']);
    }

    private static function plain(string $name): string
    {
        return mb_strtolower(trim(str_replace('-', ' ', $name)));
    }

    private function units(): array
    {
        if ($this->units !== null) { return $this->units; }
        $map = msLoadMapFromString('MAP END', ROOT, null);
        $layer = new \layerObj($map);
        $layer->type = MS_LAYER_POLYGON;
        $layer->data = $this->path;
        if ($layer->open() !== MS_SUCCESS) { throw new \RuntimeException('Place names are unavailable.', 503); }
        $items = [];
        for ($i = 0; $i < $layer->numitems; $i++) { $items[$layer->getItem($i)] = $i; }
        $this->units = [];
        $layer->whichShapes(new \rectObj(-180, -90, 180, 90));
        while ($shape = $layer->nextShape()) {
            $read = static fn(?string $field): string => $field === null ? '' : self::plain((string)$shape->getValue($items[$field]));
            $this->units[$shape->getValue($items[$this->id])] = ['names' => array_map($read, $this->names), 'country' => $read($this->country), 'region' => $read($this->region)];
        }
        $layer->close();
        return $this->units;
    }
}

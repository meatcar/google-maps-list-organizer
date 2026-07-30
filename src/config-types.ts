export interface Bounds {
  latMin: number;
  latMax: number;
  lngMin: number;
  lngMax: number;
}

export interface Config {
  // Name of the list you're moving places FROM — must match exactly as it appears in Google Maps.
  sourceList: string;

  // Name of the list you're moving places TO — must be created manually in Google Maps first.
  destList: string;

  // Bounding box for filtering places by location. Pick a preset from BOUNDS,
  // or define your own: { latMin, latMax, lngMin, lngMax }.
  bounds: Bounds;

  // Number of places fetched per API page. 500 is the Maps maximum — no need to change this default value.
  pageSize: number;
}

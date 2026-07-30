import * as fs from 'fs';
import * as path from 'path';
import { Bounds, Config } from './config-types';
import { LOCAL_CONFIG_FILE, parseLocalConfig } from './config-support';

// Visualize any bounding box at: http://bboxfinder.com/#latMin,lngMin,latMax,lngMax
// To add a new city: find its lat/lng extents on the map, verify at bboxfinder, add an entry here.
export const BOUNDS = {
  seoul:     { latMin: 37.40, latMax: 37.72, lngMin: 126.75, lngMax: 127.25 }, // http://bboxfinder.com/#37.40,126.75,37.72,127.25
  busan:     { latMin: 35.02, latMax: 35.28, lngMin: 128.90, lngMax: 129.30 }, // http://bboxfinder.com/#35.02,128.90,35.28,129.30
  jeju:      { latMin: 33.20, latMax: 33.60, lngMin: 126.15, lngMax: 127.00 }, // http://bboxfinder.com/#33.20,126.15,33.60,127.00 (whole island - includes Udo)
  japan:     { latMin: 30.50, latMax: 45.70, lngMin: 129.50, lngMax: 153.00 }, // http://bboxfinder.com/#30.50,129.50,45.70,153.00 (Kyushu, Honshu, Shikoku, Hokkaido)
  tokyo:     { latMin: 35.55, latMax: 35.82, lngMin: 139.60, lngMax: 139.92 }, // http://bboxfinder.com/#35.55,139.60,35.82,139.92
  taiwan:    { latMin: 21.90, latMax: 25.35, lngMin: 119.90, lngMax: 122.10 }, // http://bboxfinder.com/#21.90,119.90,25.35,122.10 (whole island)
  taipei:    { latMin: 24.95, latMax: 25.18, lngMin: 121.42, lngMax: 121.67 }, // http://bboxfinder.com/#24.95,121.42,25.18,121.67
  paris:     { latMin: 48.75, latMax: 49.00, lngMin:   2.20, lngMax:   2.55 }, // http://bboxfinder.com/#48.75,2.20,49.00,2.55
  london:    { latMin: 51.30, latMax: 51.70, lngMin:  -0.50, lngMax:   0.30 }, // http://bboxfinder.com/#51.30,-0.50,51.70,0.30
  nyc:       { latMin: 40.57, latMax: 40.92, lngMin: -74.02, lngMax: -73.70 }, // http://bboxfinder.com/#40.57,-74.02,40.92,-73.70
  hong_kong: { latMin: 22.15, latMax: 22.50, lngMin: 113.82, lngMax: 114.44 }, // http://bboxfinder.com/#22.15,113.82,22.50,114.44
};

export type { Bounds, Config };

const defaults: Config = {
  sourceList: 'Want to go',
  destList: 'Japan WTG',
  bounds: BOUNDS.japan,
  pageSize: 500,
};

// Personal settings live in config.local.json, which is gitignored. Copy
// config.local.example.json to config.local.json and edit it there so your
// list names and bounds never show up in `git status`.
function loadLocalConfig(): Partial<Config> {
  const file = path.join(process.cwd(), LOCAL_CONFIG_FILE);
  if (!fs.existsSync(file)) return {};

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (error) {
    throw new Error(`${LOCAL_CONFIG_FILE}: invalid JSON — ${error instanceof Error ? error.message : error}`);
  }

  return parseLocalConfig(raw, BOUNDS);
}

export const config: Config = { ...defaults, ...loadLocalConfig() };

// Derived from destList for use as a filename slug — e.g. "Hong Kong WTG" → "hong-kong-wtg"
export const destSlug = config.destList.toLowerCase().replace(/\s+/g, '-');

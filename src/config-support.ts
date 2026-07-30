import { Bounds, Config } from './config-types';

export const LOCAL_CONFIG_FILE = 'config.local.json';

export function parseBounds(value: unknown, presets: Record<string, Bounds>): Bounds {
  if (typeof value === 'string') {
    const preset = presets[value];
    if (!preset) {
      throw new Error(
        `${LOCAL_CONFIG_FILE}: unknown bounds preset "${value}". ` +
        `Available presets: ${Object.keys(presets).join(', ')}.`,
      );
    }
    return preset;
  }

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${LOCAL_CONFIG_FILE}: "bounds" must be a preset name or a {latMin, latMax, lngMin, lngMax} object.`);
  }

  const bounds = value as Record<string, unknown>;
  for (const key of ['latMin', 'latMax', 'lngMin', 'lngMax'] as const) {
    if (typeof bounds[key] !== 'number' || !Number.isFinite(bounds[key])) {
      throw new Error(`${LOCAL_CONFIG_FILE}: "bounds.${key}" must be a number.`);
    }
  }
  return value as Bounds;
}

/**
 * Validate the parsed contents of config.local.json.
 *
 * Every key is optional so a local file can override just one value; unknown
 * keys are ignored to keep older config files working.
 */
export function parseLocalConfig(raw: unknown, presets: Record<string, Bounds>): Partial<Config> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${LOCAL_CONFIG_FILE}: expected a JSON object.`);
  }

  const { sourceList, destList, bounds, pageSize } = raw as Record<string, unknown>;
  const local: Partial<Config> = {};

  for (const [key, value] of [['sourceList', sourceList], ['destList', destList]] as const) {
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`${LOCAL_CONFIG_FILE}: "${key}" must be a non-empty string.`);
    }
    local[key] = value;
  }

  if (bounds !== undefined) local.bounds = parseBounds(bounds, presets);

  if (pageSize !== undefined) {
    if (typeof pageSize !== 'number' || !Number.isInteger(pageSize) || pageSize < 1) {
      throw new Error(`${LOCAL_CONFIG_FILE}: "pageSize" must be a positive integer.`);
    }
    local.pageSize = pageSize;
  }

  return local;
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBounds, parseLocalConfig } from './config-support';

const presets = {
  tokyo: { latMin: 35.55, latMax: 35.82, lngMin: 139.60, lngMax: 139.92 },
};

test('parseBounds resolves a preset name', () => {
  assert.deepEqual(parseBounds('tokyo', presets), presets.tokyo);
});

test('parseBounds lists the available presets when the name is unknown', () => {
  assert.throws(() => parseBounds('atlantis', presets), /unknown bounds preset "atlantis".*tokyo/s);
});

test('parseBounds accepts an inline bounding box', () => {
  const inline = { latMin: 1, latMax: 2, lngMin: 3, lngMax: 4 };
  assert.deepEqual(parseBounds(inline, presets), inline);
});

test('parseBounds rejects an inline box with a missing edge', () => {
  assert.throws(() => parseBounds({ latMin: 1, latMax: 2, lngMin: 3 }, presets), /"bounds.lngMax" must be a number/);
});

test('parseLocalConfig returns only the keys that were overridden', () => {
  assert.deepEqual(parseLocalConfig({ destList: 'Tokyo WTG' }, presets), { destList: 'Tokyo WTG' });
});

test('parseLocalConfig ignores unknown keys so older config files keep working', () => {
  assert.deepEqual(parseLocalConfig({ chromeProfile: 'Profile 3' }, presets), {});
});

test('parseLocalConfig rejects an empty list name rather than silently using it', () => {
  assert.throws(() => parseLocalConfig({ sourceList: '   ' }, presets), /"sourceList" must be a non-empty string/);
});

test('parseLocalConfig rejects a non-integer pageSize', () => {
  assert.throws(() => parseLocalConfig({ pageSize: 12.5 }, presets), /"pageSize" must be a positive integer/);
});

test('parseLocalConfig rejects a JSON array', () => {
  assert.throws(() => parseLocalConfig([], presets), /expected a JSON object/);
});

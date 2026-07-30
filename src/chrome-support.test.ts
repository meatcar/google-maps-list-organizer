import assert from 'node:assert/strict';
import test from 'node:test';
import { buildChromeArgs, chromeExecutableCandidates } from './chrome-support';

test('buildChromeArgs creates a no-focus headless browser command', () => {
  const args = buildChromeArgs('headless', '/tmp/maps-profile');

  assert.ok(args.includes('--headless=new'));
  assert.ok(args.includes('--remote-debugging-port=9222'));
  assert.ok(args.includes('--user-data-dir=/tmp/maps-profile'));
  assert.equal(args.at(-1), 'https://www.google.com/maps');
});

test('buildChromeArgs leaves headless mode out of visible browser commands', () => {
  const args = buildChromeArgs('visible', '/tmp/maps-profile');

  assert.equal(args.some(arg => arg.startsWith('--headless')), false);
});

test('chromeExecutableCandidates supports Linux Chromium and Chrome', () => {
  assert.deepEqual(chromeExecutableCandidates('linux'), [
    'chromium',
    'google-chrome-stable',
    'google-chrome',
  ]);
});

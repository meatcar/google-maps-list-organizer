import * as fs from 'fs';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';
import { buildChromeArgs, ChromeMode, chromeExecutableCandidates } from './chrome-support';

const rootDir = process.cwd();
const tmpDir = path.join(rootDir, 'tmp');
const profilePath = path.join(rootDir, '.chrome-session');
const pidFile = path.join(tmpDir, 'chrome.pid');
const legacyPidFile = '/tmp/google-maps-list-organizer-chromium.pid';
const logFile = path.join(tmpDir, 'chrome.log');
const cdpUrl = 'http://127.0.0.1:9222/json/version';

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readManagedPid(): number | null {
  for (const file of [pidFile, legacyPidFile]) {
    if (!fs.existsSync(file)) continue;
    const pid = Number.parseInt(fs.readFileSync(file, 'utf8').trim(), 10);
    if (Number.isInteger(pid) && processIsRunning(pid)) return pid;
  }
  return null;
}

async function getCdpVersion(): Promise<{ Browser?: string } | null> {
  try {
    const response = await fetch(cdpUrl, { signal: AbortSignal.timeout(1000) });
    if (!response.ok) return null;
    return await response.json() as { Browser?: string };
  } catch {
    return null;
  }
}

async function waitForCdp(expected: boolean, timeoutMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (Boolean(await getCdpVersion()) === expected) return true;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return false;
}

function findChromeExecutable(): string {
  const candidates = process.env.CHROME_BIN
    ? [process.env.CHROME_BIN]
    : chromeExecutableCandidates(process.platform);

  for (const candidate of candidates) {
    if (candidate.includes(path.sep) && fs.existsSync(candidate)) return candidate;
    const result = spawnSync(candidate, ['--version'], { stdio: 'ignore' });
    if (!result.error && result.status === 0) return candidate;
  }

  throw new Error(`Chrome/Chromium not found. Set CHROME_BIN to its executable path.`);
}

async function stopChrome(): Promise<void> {
  const pid = readManagedPid();
  if (!pid) {
    if (await getCdpVersion()) {
      throw new Error('CDP port 9222 is active, but its process is not managed by this repository.');
    }
    console.log('Chrome is not running.');
    return;
  }

  process.kill(pid, 'SIGTERM');
  const stopped = await waitForCdp(false, 10_000);
  if (!stopped && processIsRunning(pid)) {
    process.kill(pid, 'SIGKILL');
    await waitForCdp(false, 5_000);
  }

  for (const file of [pidFile, legacyPidFile]) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  console.log('Chrome stopped.');
}

async function launchChrome(mode: ChromeMode): Promise<void> {
  const active = await getCdpVersion();
  if (active) {
    throw new Error(`${active.Browser ?? 'Chrome'} is already listening on port 9222. Run \`pnpm stop-chrome\` first.`);
  }

  fs.mkdirSync(tmpDir, { recursive: true });
  const executable = findChromeExecutable();
  const logFd = fs.openSync(logFile, 'a');
  const child = spawn(executable, buildChromeArgs(mode, profilePath), {
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  fs.closeSync(logFd);
  fs.writeFileSync(pidFile, String(child.pid));

  if (!await waitForCdp(true)) {
    if (child.pid && processIsRunning(child.pid)) process.kill(child.pid, 'SIGTERM');
    throw new Error(`Chrome failed to start. See ${logFile}`);
  }

  const version = await getCdpVersion();
  console.log(`${version?.Browser ?? 'Chrome'} started in ${mode} mode.`);
  console.log(`Profile: ${profilePath}`);
  console.log(`Log: ${logFile}`);
}

async function showStatus(): Promise<void> {
  const version = await getCdpVersion();
  if (!version) {
    console.log('Chrome is stopped.');
    return;
  }
  console.log(`${version.Browser ?? 'Chrome'} is listening on port 9222.`);
  console.log(`Managed PID: ${readManagedPid() ?? 'unknown'}`);
}

async function main() {
  const action = process.argv[2];
  if (action === 'visible' || action === 'headless') return launchChrome(action);
  if (action === 'stop') return stopChrome();
  if (action === 'status') return showStatus();
  throw new Error('Usage: tsx src/chrome.ts <visible|headless|stop|status>');
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

import * as fs from 'fs';
import { chromium, Locator, Page } from 'playwright';
import { config, destSlug } from './config';
import { SavedPlace } from './types';
import {
  coordinateDistanceSquared,
  extractMapsCoordinates,
  listNamesEqual,
  parseMoveOptions,
  placeKey,
  removeFailedPlace,
} from './move-support';

const PROGRESS_FILE = 'tmp/progress.json';
const FAILED_FILE = 'tmp/failed.json';
const PAUSE_MS = 2000;
const BETWEEN_PLACES_MS = () => 3000 + Math.random() * 2000; // 3–5s between places

// CLI flags: --input=PATH to use a reviewed place file, --limit=N to process only N places,
// --dry-run to navigate without clicking, --retry to retry failed places.
const defaultInputFile = `tmp/${destSlug}-places.json`;
const { inputFile, limit, dryRun, retryFailed } = parseMoveOptions(process.argv.slice(2), defaultInputFile);

function loadProgress(): Set<string> {
  if (!fs.existsSync(PROGRESS_FILE)) return new Set();
  const data = JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf-8')) as string[];
  return new Set(data);
}

function saveProgress(done: Set<string>) {
  fs.writeFileSync(PROGRESS_FILE, JSON.stringify([...done], null, 2));
}

function loadFailed(): Set<string> {
  if (!fs.existsSync(FAILED_FILE)) return new Set();
  const data = JSON.parse(fs.readFileSync(FAILED_FILE, 'utf-8')) as SavedPlace[];
  return new Set(data.map(placeKey));
}

function saveFailed(failed: SavedPlace[]) {
  fs.writeFileSync(FAILED_FILE, JSON.stringify(failed, null, 2));
}

async function findListItemByName(listItems: Locator, name: string): Promise<Locator | null> {
  const count = await listItems.count();
  for (let index = 0; index < count; index++) {
    const item = listItems.nth(index);
    const label = await item.locator('.mLuXec').textContent().catch(() => null);
    if (label && listNamesEqual(label, name)) return item;
  }
  return null;
}

async function findClosestResultByCoordinates(
  resultsList: Locator,
  target: SavedPlace['coordinates'],
): Promise<Locator | null> {
  let closest: Locator | null = null;
  let closestDistance = Infinity;
  const count = await resultsList.count();

  for (let index = 0; index < count; index++) {
    const result = resultsList.nth(index);
    const href = await result.locator('a[href*="/maps/place/"]').first().getAttribute('href').catch(() => null);
    const coordinates = href ? extractMapsCoordinates(href) : null;
    if (!coordinates) continue;

    const distance = coordinateDistanceSquared(coordinates, target);
    if (distance < closestDistance) {
      closest = result;
      closestDistance = distance;
    }
  }

  // Roughly 100 m at Toronto's latitude. Saved-place links normally match exactly,
  // while the threshold tolerates small coordinate changes in Google's result data.
  return closestDistance <= 0.001 ** 2 ? closest : null;
}

async function removeFromAllLists(page: Page): Promise<void> {
  const saveBtn = page.locator('button[data-value^="Saved"]');
  await saveBtn.click();
  await page.waitForTimeout(PAUSE_MS);
  const listItems = page.locator('div[role="menuitemradio"]');
  if (!await listItems.first().isVisible().catch(() => false)) return;
  const checkedItems = listItems.filter({ has: page.locator('[aria-checked="true"]') });
  const count = await checkedItems.count();
  for (let i = 0; i < count; i++) {
    await checkedItems.nth(0).click();
    await page.waitForTimeout(500);
  }
  await page.keyboard.press('Escape');
}

async function movePlaceToList(page: Page, place: SavedPlace): Promise<boolean> {
  await page.goto(place.url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(PAUSE_MS);

  if (dryRun) return true;

  // If the search returned multiple results, find and click the saved one
  const saveBtn = page.locator('button[data-value^="Saved"]');
  if (!await saveBtn.first().isVisible().catch(() => false)) {
    const resultsList = page.locator('div[role="article"]');
    await resultsList.first().waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
    const resultsCount = await resultsList.count().catch(() => 0);

    if (resultsCount > 0) {
      // Saved badges disappear from result cards intermittently. Prefer the result
      // whose Maps link coordinates match the coordinates captured during extraction.
      const coordinateMatch = await findClosestResultByCoordinates(resultsList, place.coordinates);
      const savedArticle = resultsList.filter({ hasText: `Saved in ${config.sourceList}` }).first();
      const result = coordinateMatch
        ?? (await savedArticle.isVisible().catch(() => false) ? savedArticle : null);

      if (!result) {
        console.log(`  ✗ No search result matched the saved coordinates — skipping`);
        return false;
      }

      await result.click();
      await page.waitForTimeout(PAUSE_MS);
    } else {
      // Single wrong result (e.g. different city) — unsaved button present, bail fast.
      const unsavedBtn = page.locator('button[data-value="Save"]').first();
      if (await unsavedBtn.isVisible().catch(() => false)) {
        console.log(`  ✗ Place not saved in source list (wrong search result) — skipping`);
        return false;
      }
    }
  }

  // Wait for the save button to appear (place card may slide in after a click)
  const saveBtnFound = await saveBtn.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false);

  if (saveBtnFound && await page.locator('text=Permanently closed').isVisible().catch(() => false)) {
    console.log(`  ✦ Permanently closed — removing from all lists`);
    await removeFromAllLists(page);
    return true;
  }
  if (!saveBtnFound) {
    const screenshotSlug = place.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 40);
    const screenshotPath = `tmp/screenshots/failure-${screenshotSlug}.png`;
    fs.mkdirSync('tmp/screenshots', { recursive: true });
    await page.screenshot({ path: screenshotPath });
    console.log(`  ✗ Save button not found (screenshot → ${screenshotPath})`);
    return false;
  }

  await saveBtn.click();
  await page.waitForTimeout(PAUSE_MS);

  // List items use role="menuitemradio" with aria-checked
  const listItems = page.locator('div[role="menuitemradio"]');
  if (!await listItems.first().isVisible().catch(() => false)) {
    console.log(`  ✗ List picker did not open`);
    await page.keyboard.press('Escape');
    return false;
  }

  const destItem = await findListItemByName(listItems, config.destList);
  if (!destItem || !await destItem.isVisible().catch(() => false)) {
    console.log(`  ✗ "${config.destList}" not found in list picker`);
    await page.keyboard.press('Escape');
    return false;
  }

  const sourceItem0 = await findListItemByName(listItems, config.sourceList);
  if (!sourceItem0 || !await sourceItem0.isVisible().catch(() => false)) {
    console.log(`  ✗ Source list "${config.sourceList}" not found in list picker`);
    await page.keyboard.press('Escape');
    return false;
  }

  // Check current state
  const destChecked = await destItem.getAttribute('aria-checked');
  const sourceChecked0 = await sourceItem0.getAttribute('aria-checked');

  // Already fully moved — close picker and count as success (will be added to progress)
  if (destChecked === 'true' && sourceChecked0 !== 'true') {
    await page.keyboard.press('Escape');
    console.log(`  (already in ${config.destList})`);
    return true;
  }

  // Step 1: add to dest list (close picker first if already in both lists)
  if (destChecked !== 'true') {
    await destItem.click();
    // Wait for save to register — check for failure toast
    await page.waitForTimeout(PAUSE_MS * 2);
    const failedToast = page.locator('text=Failed to save');
    if (await failedToast.isVisible().catch(() => false)) {
      console.log(`  ✗ Google reported "Failed to save" — skipping`);
      await page.keyboard.press('Escape');
      return false;
    }
  } else {
    // Already in dest — picker is still open, close it before re-opening
    await page.keyboard.press('Escape');
    await page.waitForTimeout(PAUSE_MS);
  }

  // Step 2: re-open picker — wait for button to update to "Saved (2)" then click
  await page.waitForSelector('button[data-value="Saved (2)"]', { timeout: 5000 }).catch(() => {});
  const saveBtn2 = page.locator('button[data-value^="Saved"]');
  await saveBtn2.click();
  await page.waitForTimeout(PAUSE_MS);

  const listItems2 = page.locator('div[role="menuitemradio"]');
  if (!await listItems2.first().isVisible().catch(() => false)) {
    console.log(`  ✗ Picker did not re-open`);
    return false;
  }

  const sourceItem = await findListItemByName(listItems2, config.sourceList);
  if (!sourceItem || !await sourceItem.isVisible().catch(() => false)) {
    console.log(`  ✗ Source list "${config.sourceList}" not found after adding destination`);
    await page.keyboard.press('Escape');
    return false;
  }

  const sourceChecked = await sourceItem.getAttribute('aria-checked');
  if (sourceChecked === 'true') {
    await sourceItem.click();
    await page.waitForTimeout(PAUSE_MS);
  }

  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);

  // Re-open the picker and verify the final state before recording progress.
  const verifySaveBtn = page.locator('button[data-value^="Saved"]').first();
  if (!await verifySaveBtn.isVisible().catch(() => false)) {
    console.log(`  ✗ Could not verify final list membership`);
    return false;
  }
  await verifySaveBtn.click();
  await page.waitForTimeout(PAUSE_MS);

  const verifyItems = page.locator('div[role="menuitemradio"]');
  const verifyDestItem = await findListItemByName(verifyItems, config.destList);
  const verifySourceItem = await findListItemByName(verifyItems, config.sourceList);
  const finalDestChecked = await verifyDestItem?.getAttribute('aria-checked');
  const finalSourceChecked = await verifySourceItem?.getAttribute('aria-checked');
  await page.keyboard.press('Escape');

  if (finalDestChecked !== 'true' || finalSourceChecked === 'true') {
    console.log(`  ✗ Move verification failed (destination=${finalDestChecked}, source=${finalSourceChecked})`);
    return false;
  }

  // Write note to the dest list entry if one exists
  // The textarea with aria-label="Add note" appears under the dest list row;
  // focus is automatic after adding to the list so we just wait and type.
  if (place.note) {
    await page.waitForTimeout(PAUSE_MS);
    const noteInput = page.locator('div[aria-label="Saved in Your Places"] textarea');
    if (await noteInput.isVisible().catch(() => false)) {
      await noteInput.fill(place.note);
      await page.waitForTimeout(500);
    } else {
      console.log(`  ⚠ Note not written (input not found): "${place.note}"`);
    }
  }

  return true;
}

async function main() {
  const destPlaces: SavedPlace[] = JSON.parse(
    fs.readFileSync(inputFile, 'utf-8')
  );
  console.log(`Input: ${inputFile}`);

  const done = loadProgress();
  const previouslyFailed = retryFailed ? new Set<string>() : loadFailed();
  const remaining = destPlaces
    .filter(p => !done.has(placeKey(p)) && !previouslyFailed.has(placeKey(p)))
    .slice(0, isFinite(limit) ? limit : undefined);

  const skippedFailed = retryFailed ? 0 : previouslyFailed.size;
  console.log(`${config.destList}: ${destPlaces.length} total, ${done.size} moved, ${skippedFailed > 0 ? `${skippedFailed} skipped (failed), ` : ''}${remaining.length} to process`);
  if (dryRun) console.log('DRY RUN — navigating only, no changes\n');
  else console.log('');

  if (remaining.length === 0) {
    console.log('All done!');
    return;
  }

  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222').catch(() => {
    console.error('Could not connect to Chrome. Run `pnpm run launch-chrome` first, then try again.');
    process.exit(1);
  });
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.newPage();

  let moved = 0;
  // When retrying, start with the full prior failed list so unretried failures are preserved.
  let failedPlaces: SavedPlace[] = retryFailed && fs.existsSync(FAILED_FILE)
    ? JSON.parse(fs.readFileSync(FAILED_FILE, 'utf-8'))
    : [];

  for (const [index, place] of remaining.entries()) {
    process.stdout.write(`[${index + 1}/${remaining.length}] "${place.name}" ... `);
    const ok = await movePlaceToList(page, place);
    if (ok) {
      if (!dryRun) {
        done.add(placeKey(place));
        saveProgress(done);
        failedPlaces = removeFailedPlace(failedPlaces, place);
        saveFailed(failedPlaces);
      }
      moved++;
      console.log('✓');
    } else {
      if (!failedPlaces.some(failed => placeKey(failed) === placeKey(place))) {
        failedPlaces.push(place);
      }
      saveFailed(failedPlaces);
    }
    await page.waitForTimeout(BETWEEN_PLACES_MS());
  }

  console.log(`\nDone. ${dryRun ? 'Navigated' : 'Moved'}: ${moved}, Failed: ${failedPlaces.length}`);
  if (failedPlaces.length > 0) console.log(`Failed places → ${FAILED_FILE}`);
  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

import * as fs from "node:fs";
import { chromium, Locator, Page } from "playwright";
import { CDP_ENDPOINT } from "./chrome-support";
import { config, destSlug } from "./config";
import { SavedPlace } from "./types";
import {
	coordinateDistanceSquared,
	extractMapsCoordinates,
	listNamesEqual,
	parseMoveOptions,
	placeKey,
	normalizePlaceName,
	placeSearchUrls,
	removeFailedPlace,
} from "./move-support";

const PROGRESS_FILE = "tmp/progress.json";
const FAILED_FILE = "tmp/failed.json";
const PAUSE_MS = 2000;
// Google propagates list membership asynchronously; re-read before failing a move.
const VERIFY_ATTEMPTS = 3;
// Upper bound on the note-writing pass so a stuck row cannot stall a whole run.
const NOTES_PASS_MAX_MS = 10 * 60 * 1000;
const BETWEEN_PLACES_MS = () => 3000 + Math.random() * 2000; // 3–5s between places

// CLI flags: --input=PATH to use a reviewed place file, --limit=N to process only N places,
// --dry-run to navigate without clicking, --retry to retry failed places,
// --notes-only to skip the moves and just write notes.
const defaultInputFile = `tmp/${destSlug}-places.json`;
const { inputFile, limit, dryRun, retryFailed, notesOnly } = parseMoveOptions(
	process.argv.slice(2),
	defaultInputFile,
);

/**
 * Read a JSON file written by an earlier run.
 *
 * A run interrupted mid-write leaves truncated JSON behind. Failing loudly here
 * beats a bare SyntaxError, since the fix is to inspect or delete the file.
 */
function readJsonFile<T>(path: string): T {
	try {
		return JSON.parse(fs.readFileSync(path, "utf-8")) as T;
	} catch (err) {
		throw new Error(
			`Could not read ${path}: ${err instanceof Error ? err.message : err}. ` +
				`If it is corrupt, inspect it or run \`pnpm reset\` to start over.`,
		);
	}
}

function loadProgress(): Set<string> {
	if (!fs.existsSync(PROGRESS_FILE)) return new Set();
	return new Set(readJsonFile<string[]>(PROGRESS_FILE));
}

function saveProgress(done: Set<string>) {
	fs.writeFileSync(PROGRESS_FILE, JSON.stringify([...done], null, 2));
}

function loadFailed(): Set<string> {
	if (!fs.existsSync(FAILED_FILE)) return new Set();
	return new Set(readJsonFile<SavedPlace[]>(FAILED_FILE).map(placeKey));
}

function saveFailed(failed: SavedPlace[]) {
	fs.writeFileSync(FAILED_FILE, JSON.stringify(failed, null, 2));
}

async function findListItemByName(
	listItems: Locator,
	name: string,
): Promise<Locator | null> {
	const count = await listItems.count();
	for (let index = 0; index < count; index++) {
		const item = listItems.nth(index);
		const label = await item
			.locator(".mLuXec")
			.textContent()
			.catch(() => null);
		if (label && listNamesEqual(label, name)) return item;
	}
	return null;
}

async function findClosestResultByCoordinates(
	resultsList: Locator,
	target: SavedPlace["coordinates"],
): Promise<Locator | null> {
	let closest: Locator | null = null;
	let closestDistance = Infinity;
	const count = await resultsList.count();

	for (let index = 0; index < count; index++) {
		const result = resultsList.nth(index);
		const href = await result
			.locator('a[href*="/maps/place/"]')
			.first()
			.getAttribute("href")
			.catch(() => null);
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
	if (
		!(await listItems
			.first()
			.isVisible()
			.catch(() => false))
	)
		return;
	const checkedItems = listItems.filter({
		has: page.locator('[aria-checked="true"]'),
	});
	const count = await checkedItems.count();
	for (let i = 0; i < count; i++) {
		await checkedItems.nth(0).click();
		await page.waitForTimeout(500);
	}
	await page.keyboard.press("Escape");
}

/**
 * Navigate to `url` and leave the page on the saved place's card.
 * Returns false when no result on the page matches the saved coordinates.
 */
async function openPlaceCard(
	page: Page,
	place: SavedPlace,
	url: string,
): Promise<boolean> {
	await page.goto(url, { waitUntil: "domcontentloaded" });
	await page.waitForTimeout(PAUSE_MS);

	const saveBtn = page.locator('button[data-value^="Saved"]');
	if (
		await saveBtn
			.first()
			.isVisible()
			.catch(() => false)
	)
		return true;

	const resultsList = page.locator('div[role="article"]');
	await resultsList
		.first()
		.waitFor({ state: "visible", timeout: 8000 })
		.catch(() => {});
	const resultsCount = await resultsList.count().catch(() => 0);

	if (resultsCount > 0) {
		// Saved badges disappear from result cards intermittently. Prefer the result
		// whose Maps link coordinates match the coordinates captured during extraction.
		const coordinateMatch = await findClosestResultByCoordinates(
			resultsList,
			place.coordinates,
		);
		const savedArticle = resultsList
			.filter({ hasText: `Saved in ${config.sourceList}` })
			.first();
		const result =
			coordinateMatch ??
			((await savedArticle.isVisible().catch(() => false))
				? savedArticle
				: null);

		if (!result) return false;

		await result.click();
		await page.waitForTimeout(PAUSE_MS);
		return true;
	}

	// Single wrong result (e.g. different city) — unsaved button present, bail fast.
	const unsavedBtn = page.locator('button[data-value="Save"]').first();
	if (await unsavedBtn.isVisible().catch(() => false)) return false;

	return true;
}

/**
 * Re-open the picker and confirm the place sits in the destination list only.
 *
 * Google propagates list membership asynchronously, so a single read right
 * after the clicks intermittently still shows the old state and fails a move
 * that actually landed. Re-check a few times before giving up.
 */
async function verifyMoved(page: Page): Promise<boolean> {
	let destChecked: string | null | undefined;
	let sourceChecked: string | null | undefined;

	for (let attempt = 0; attempt < VERIFY_ATTEMPTS; attempt++) {
		if (attempt > 0) await page.waitForTimeout(PAUSE_MS);

		const verifySaveBtn = page.locator('button[data-value^="Saved"]').first();
		if (!(await verifySaveBtn.isVisible().catch(() => false))) continue;

		await verifySaveBtn.click();
		await page.waitForTimeout(PAUSE_MS);

		const verifyItems = page.locator('div[role="menuitemradio"]');
		const destItem = await findListItemByName(verifyItems, config.destList);
		const sourceItem = await findListItemByName(verifyItems, config.sourceList);
		destChecked = await destItem?.getAttribute("aria-checked");
		sourceChecked = await sourceItem?.getAttribute("aria-checked");
		await page.keyboard.press("Escape");

		if (destChecked === "true" && sourceChecked !== "true") return true;
		await page.waitForTimeout(500);
	}

	console.log(
		`  ✗ Move verification failed (destination=${destChecked}, source=${sourceChecked})`,
	);
	return false;
}

/**
 * Open the destination list in the saved-lists panel.
 *
 * Notes are only editable from this view — a place's own card has no note field
 * at all — so note writing is a separate pass rather than part of each move.
 */
async function openDestList(page: Page): Promise<void> {
	await page.goto("https://www.google.com/maps", {
		waitUntil: "domcontentloaded",
	});
	await page.waitForTimeout(PAUSE_MS);
	await page.getByRole("button", { name: "Saved" }).click();
	await page.waitForTimeout(PAUSE_MS);
	await page.getByText(config.destList, { exact: true }).first().click();
	await page.waitForTimeout(PAUSE_MS * 3);
}

/**
 * Write notes onto destination-list rows.
 *
 * The list is virtualized, so rows are scrolled into existence before matching.
 * Returns the names of places whose note could not be written.
 */
async function writeNotes(
	page: Page,
	notesByName: Map<string, string>,
): Promise<string[]> {
	await openDestList(page);

	const remaining = new Map(notesByName);
	let idleScrolls = 0;
	const deadline = Date.now() + NOTES_PASS_MAX_MS;

	// The list is long and virtualized, and freshly-moved places land at the end,
	// so keep scrolling well past the first stretch of already-noted rows.
	while (remaining.size > 0 && idleScrolls < 40 && Date.now() < deadline) {
		const rows = page.locator("div.BsJqK");
		const count = await rows.count();
		let wroteThisPass = false;

		for (let index = 0; index < count; index++) {
			const row = rows.nth(index);
			const text = await row.innerText().catch(() => "");
			const name = normalizePlaceName(text.split("\n")[0] ?? "");
			if (!name) continue;

			const note = remaining.get(name);
			if (note === undefined) continue;

			// A row with no note yet keeps its textarea collapsed to zero size until
			// the "Add note" button expands it; rows that already have a note show the
			// textarea directly.
			const addNote = row.locator('button[aria-label="Add note"]').first();
			if (await addNote.count()) {
				await addNote.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
				await addNote.click({ timeout: 5000 }).catch(() => {});
				await page.waitForTimeout(800);
			}

			const input = row.locator("textarea").first();
			// A matched row can still sit outside the viewport, where its textarea
			// reports as not visible and cannot be filled. Virtualized rows can also
			// detach mid-scroll, so this must not be allowed to block the pass.
			await input.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
			if (!(await input.isVisible().catch(() => false))) continue;

			if ((await input.inputValue().catch(() => "")) !== note) {
				await input.click({ timeout: 5000 }).catch(() => {});
				if (
					!(await input
						.fill(note)
						.then(() => true)
						.catch(() => false))
				)
					continue;
				// Blur commits the note; Maps saves on blur with no explicit button.
				await input.press("Tab");
				await page.waitForTimeout(1200);
			}
			remaining.delete(name);
			wroteThisPass = true;
			console.log(`  ✎ note → ${name}`);
		}

		idleScrolls = wroteThisPass ? 0 : idleScrolls + 1;
		await page.mouse.move(300, 500);
		await page.mouse.wheel(0, 1200);
		await page.waitForTimeout(900);
	}

	return [...remaining.keys()];
}

async function movePlaceToList(
	page: Page,
	place: SavedPlace,
): Promise<boolean> {
	if (dryRun) {
		await page.goto(place.url, { waitUntil: "domcontentloaded" });
		await page.waitForTimeout(PAUSE_MS);
		return true;
	}

	// Try each search URL in turn; later ones recover places whose name alone
	// resolves to the wrong place or to nothing at all.
	const saveBtn = page.locator('button[data-value^="Saved"]');
	const urls = placeSearchUrls(place);
	let saveBtnFound = false;

	for (const [attempt, url] of urls.entries()) {
		if (!(await openPlaceCard(page, place, url))) continue;

		// Wait for the save button to appear (place card may slide in after a click)
		saveBtnFound = await saveBtn
			.waitFor({ state: "visible", timeout: 8000 })
			.then(() => true)
			.catch(() => false);
		if (saveBtnFound) {
			if (attempt > 0)
				console.log(`  ↻ name search failed — recovered via fallback search`);
			break;
		}
	}

	if (
		saveBtnFound &&
		(await page
			.locator("text=Permanently closed")
			.isVisible()
			.catch(() => false))
	) {
		console.log(`  ✦ Permanently closed — removing from all lists`);
		await removeFromAllLists(page);
		return true;
	}
	if (!saveBtnFound) {
		const screenshotSlug = place.name
			.replace(/[^a-z0-9]+/gi, "-")
			.toLowerCase()
			.slice(0, 40);
		const screenshotPath = `tmp/screenshots/failure-${screenshotSlug}.png`;
		fs.mkdirSync("tmp/screenshots", { recursive: true });
		await page.screenshot({ path: screenshotPath });
		console.log(`  ✗ Save button not found (screenshot → ${screenshotPath})`);
		return false;
	}

	await saveBtn.click();
	await page.waitForTimeout(PAUSE_MS);

	// List items use role="menuitemradio" with aria-checked
	const listItems = page.locator('div[role="menuitemradio"]');
	if (
		!(await listItems
			.first()
			.isVisible()
			.catch(() => false))
	) {
		console.log(`  ✗ List picker did not open`);
		await page.keyboard.press("Escape");
		return false;
	}

	const destItem = await findListItemByName(listItems, config.destList);
	if (!destItem || !(await destItem.isVisible().catch(() => false))) {
		console.log(`  ✗ "${config.destList}" not found in list picker`);
		await page.keyboard.press("Escape");
		return false;
	}

	const sourceItem0 = await findListItemByName(listItems, config.sourceList);
	if (!sourceItem0 || !(await sourceItem0.isVisible().catch(() => false))) {
		console.log(
			`  ✗ Source list "${config.sourceList}" not found in list picker`,
		);
		await page.keyboard.press("Escape");
		return false;
	}

	// Check current state
	const destChecked = await destItem.getAttribute("aria-checked");
	const sourceChecked0 = await sourceItem0.getAttribute("aria-checked");

	// Already fully moved — close picker and count as success (will be added to progress)
	if (destChecked === "true" && sourceChecked0 !== "true") {
		await page.keyboard.press("Escape");
		console.log(`  (already in ${config.destList})`);
		return true;
	}

	// Step 1: add to dest list (close picker first if already in both lists)
	if (destChecked !== "true") {
		await destItem.click();
		// Wait for save to register — check for failure toast
		await page.waitForTimeout(PAUSE_MS * 2);
		const failedToast = page.locator("text=Failed to save");
		if (await failedToast.isVisible().catch(() => false)) {
			console.log(`  ✗ Google reported "Failed to save" — skipping`);
			await page.keyboard.press("Escape");
			return false;
		}
	} else {
		// Already in dest — picker is still open, close it before re-opening
		await page.keyboard.press("Escape");
		await page.waitForTimeout(PAUSE_MS);
	}

	// Step 2: re-open picker — wait for button to update to "Saved (2)" then click
	await page
		.waitForSelector('button[data-value="Saved (2)"]', { timeout: 5000 })
		.catch(() => {});
	const saveBtn2 = page.locator('button[data-value^="Saved"]');
	await saveBtn2.click();
	await page.waitForTimeout(PAUSE_MS);

	const listItems2 = page.locator('div[role="menuitemradio"]');
	if (
		!(await listItems2
			.first()
			.isVisible()
			.catch(() => false))
	) {
		console.log(`  ✗ Picker did not re-open`);
		return false;
	}

	const sourceItem = await findListItemByName(listItems2, config.sourceList);
	if (!sourceItem || !(await sourceItem.isVisible().catch(() => false))) {
		console.log(
			`  ✗ Source list "${config.sourceList}" not found after adding destination`,
		);
		await page.keyboard.press("Escape");
		return false;
	}

	const sourceChecked = await sourceItem.getAttribute("aria-checked");
	if (sourceChecked === "true") {
		await sourceItem.click();
		await page.waitForTimeout(PAUSE_MS);
	}

	await page.keyboard.press("Escape");
	await page.waitForTimeout(500);

	return verifyMoved(page);
}

async function main() {
	const destPlaces = readJsonFile<SavedPlace[]>(inputFile);
	console.log(`Input: ${inputFile}`);

	const done = loadProgress();

	// --notes-only backfills notes for places that were already moved, for runs
	// made before notes were written from the destination list view.
	if (notesOnly) {
		// Names are matched against the destination list itself, so a place renamed
		// since extraction has no progress entry under its current name. Take every
		// noted entry in the input file and let the list lookup decide what exists.
		const notes = new Map(
			destPlaces
				.filter((place) => place.note)
				.map((place) => [normalizePlaceName(place.name), place.note] as const),
		);
		console.log(`Backfilling ${notes.size} notes...\n`);
		if (notes.size === 0) return;

		const browser = await chromium.connectOverCDP(CDP_ENDPOINT).catch(() => {
			console.error(
				"Could not connect to Chrome. Run `pnpm run launch-chrome` first, then try again.",
			);
			process.exit(1);
		});
		const context = browser.contexts()[0];
		const page = context.pages()[0] ?? (await context.newPage());

		const unwritten = await writeNotes(page, notes);
		console.log(
			`\nNotes written: ${notes.size - unwritten.length}/${notes.size}`,
		);
		for (const name of unwritten) console.log(`  ⚠ not written: ${name}`);
		await browser.close();
		return;
	}

	const previouslyFailed = retryFailed ? new Set<string>() : loadFailed();
	const remaining = destPlaces
		.filter((p) => !done.has(placeKey(p)) && !previouslyFailed.has(placeKey(p)))
		.slice(0, Number.isFinite(limit) ? limit : undefined);

	const skippedFailed = retryFailed ? 0 : previouslyFailed.size;
	console.log(
		`${config.destList}: ${destPlaces.length} total, ${done.size} moved, ${skippedFailed > 0 ? `${skippedFailed} skipped (failed), ` : ""}${remaining.length} to process`,
	);
	if (dryRun) console.log("DRY RUN — navigating only, no changes\n");
	else console.log("");

	if (remaining.length === 0) {
		console.log("All done!");
		return;
	}

	const browser = await chromium.connectOverCDP(CDP_ENDPOINT).catch(() => {
		console.error(
			"Could not connect to Chrome. Run `pnpm run launch-chrome` first, then try again.",
		);
		process.exit(1);
	});
	const context = browser.contexts()[0];
	const page = context.pages()[0] ?? (await context.newPage());

	let moved = 0;
	// When retrying, start with the full prior failed list so unretried failures are preserved.
	let failedPlaces: SavedPlace[] =
		retryFailed && fs.existsSync(FAILED_FILE)
			? readJsonFile<SavedPlace[]>(FAILED_FILE)
			: [];

	for (const [index, place] of remaining.entries()) {
		process.stdout.write(
			`[${index + 1}/${remaining.length}] "${place.name}" ... `,
		);
		const ok = await movePlaceToList(page, place);
		if (ok) {
			if (!dryRun) {
				done.add(placeKey(place));
				saveProgress(done);
				failedPlaces = removeFailedPlace(failedPlaces, place);
				saveFailed(failedPlaces);
			}
			moved++;
			console.log("✓");
		} else {
			if (
				!failedPlaces.some((failed) => placeKey(failed) === placeKey(place))
			) {
				failedPlaces.push(place);
			}
			saveFailed(failedPlaces);
		}
		await page.waitForTimeout(BETWEEN_PLACES_MS());
	}

	// Notes are only editable from the destination list view, so they are written
	// in one pass after the moves rather than per place.
	if (!dryRun) {
		const movedWithNotes = new Map(
			remaining
				.filter((place) => place.note && done.has(placeKey(place)))
				.map((place) => [normalizePlaceName(place.name), place.note] as const),
		);
		if (movedWithNotes.size > 0) {
			console.log(`\nWriting ${movedWithNotes.size} notes...`);
			const unwritten = await writeNotes(page, movedWithNotes);
			for (const name of unwritten) {
				console.log(`  ⚠ Note not written: ${name}`);
			}
		}
	}

	console.log(
		`\nDone. ${dryRun ? "Navigated" : "Moved"}: ${moved}, Failed: ${failedPlaces.length}`,
	);
	if (failedPlaces.length > 0) console.log(`Failed places → ${FAILED_FILE}`);
	await browser.close();
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});

import * as fs from "node:fs";
import { chromium, Page } from "playwright";
import { CDP_ENDPOINT } from "./chrome-support";
import { config, destSlug } from "./config";
import { SavedPlace } from "./types";

function isInBounds(lat: number, lng: number): boolean {
	const { latMin, latMax, lngMin, lngMax } = config.bounds;
	return lat >= latMin && lat <= latMax && lng >= lngMin && lng <= lngMax;
}

function readJsonFile<T>(path: string): T {
	try {
		return JSON.parse(fs.readFileSync(path, "utf-8")) as T;
	} catch (err) {
		throw new Error(
			`Could not read ${path}: ${err instanceof Error ? err.message : err}`,
		);
	}
}

/**
 * Parse a `getlist` response body.
 *
 * Google prefixes these with the `)]}'` anti-JSON-hijacking guard. A rotated
 * session token or an interstitial makes the endpoint return HTML instead, so
 * report that rather than surfacing a bare SyntaxError mid-pagination.
 */
function parseGetlistResponse(responseText: string): unknown {
	try {
		return JSON.parse(responseText.replace(/^\)\]\}'/, "").trim());
	} catch {
		throw new Error(
			`getlist did not return JSON (got ${responseText.slice(0, 80).trim()}...). ` +
				`The session token may have rotated — re-run \`pnpm extract\`.`,
		);
	}
}

/**
 * Convert a getlist id to the unsigned decimal form Maps expects in `?cid=`.
 *
 * The payload encodes these as signed 64-bit values in a string, so negative
 * ones must be wrapped back into unsigned range before use.
 */
function toUnsignedId(raw: unknown): string | undefined {
	if (typeof raw !== "string" || !/^-?\d+$/.test(raw)) return undefined;
	const value = BigInt(raw);
	const unsigned = value < 0n ? value + (1n << 64n) : value;
	return unsigned.toString();
}

function parsePlaces(responseText: string): SavedPlace[] {
	// Positional payload: entries live at [0][8]. Each field is validated below.
	const data = parseGetlistResponse(responseText) as
		| { [0]?: { [8]?: unknown[] } }
		| undefined;
	const entries: unknown[] = data?.[0]?.[8] ?? [];
	const places: SavedPlace[] = [];

	for (const entry of entries) {
		if (!Array.isArray(entry)) continue;
		const inner = entry[1];
		if (!Array.isArray(inner)) continue;

		const name: string = entry[2] ?? inner[1] ?? "";
		const note: string = entry[3] ?? "";
		// inner[4] is the postal address; inner[2] is a different (usually empty) field.
		const address: string = inner[4] ?? "";
		const coords = inner[5];

		// inner[6] is a [signed, signed] int64 pair; the second element is the CID,
		// which Maps accepts as `?cid=` and which survives a place being renamed.
		const idPair = inner[6];
		const cid = Array.isArray(idPair) ? toUnsignedId(idPair[1]) : undefined;

		if (!Array.isArray(coords) || coords.length < 4) continue;
		const lat: number = coords[2];
		const lng: number = coords[3];
		if (typeof lat !== "number" || typeof lng !== "number") continue;

		places.push({
			name,
			note,
			address,
			...(cid ? { cid } : {}),
			url: `https://www.google.com/maps/search/${encodeURIComponent(name)}/@${lat},${lng},18z`,
			coordinates: { lat, lng },
		});
	}

	return places;
}

function extractNextCursor(responseText: string): string | null {
	// The next-page cursor lives at [1] when more pages remain.
	const data = parseGetlistResponse(responseText) as
		| { [1]?: unknown }
		| undefined;
	const cursor = data?.[1];
	return typeof cursor === "string" && cursor.length > 10 ? cursor : null;
}

async function fetchWithNextToken(
	page: Page,
	baseUrl: string,
	nextToken: string,
	limit: number,
): Promise<string> {
	// data[1] is standard base64 (+, /) but the URL uses URL-safe base64 (-, _)
	const urlSafeToken = nextToken
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=/g, "");
	const next = baseUrl.replace(/!4i\d+/, `!4i${limit}!5B${urlSafeToken}`);
	return page.evaluate(async (u) => {
		const res = await fetch(u);
		return res.text();
	}, next);
}

async function main() {
	if (fs.existsSync("tmp/progress.json") || fs.existsSync("tmp/failed.json")) {
		console.warn(
			"⚠  Stale progress detected (tmp/progress.json or tmp/failed.json exists).",
		);
		console.warn(
			"   If you are starting a new city run, clear it first: pnpm reset",
		);
		console.warn("   Continuing in 5 seconds — press Ctrl+C to abort...");
		await new Promise((resolve) => setTimeout(resolve, 5000));
		console.warn("");
	}

	const browser = await chromium.connectOverCDP(CDP_ENDPOINT).catch(() => {
		console.error(
			"Could not connect to Chrome. Run `pnpm run launch-chrome` first, then try again.",
		);
		process.exit(1);
	});
	const context = browser.contexts()[0];
	const page = context.pages()[0] ?? (await context.newPage());

	// Navigate to saved list and intercept the getlist request to get base URL + initial cursor
	// Collect ALL getlist requests fired by Maps as we scroll through the list
	const capturedUrls: string[] = [];
	page.on("request", (req) => {
		if (req.url().includes("entitylist/getlist")) capturedUrls.push(req.url());
	});

	console.log(
		`Navigating to "${config.sourceList}" to capture initial API request...`,
	);
	await page.goto("https://www.google.com/maps", {
		waitUntil: "domcontentloaded",
	});
	await page.waitForTimeout(2000);
	await page.getByRole("button", { name: "Saved" }).click();
	await page.waitForTimeout(2000);
	// Must be an exact match: a substring match picks the destination list when it
	// is named after the source (e.g. source "Good Food", dest "Good Food YYZ"),
	// which silently extracts already-moved places.
	await page.getByText(config.sourceList, { exact: true }).first().click();
	await page.waitForTimeout(3000);

	await page.waitForTimeout(2000);

	// Snapshot after initial load
	const pageUrls = [...capturedUrls];
	if (pageUrls.length === 0)
		throw new Error(
			"No getlist request captured — make sure you are logged into Google Maps",
		);

	const baseUrl = pageUrls[0];
	const allPlaces: SavedPlace[] = [];
	let pageNum = 1;
	let nextToken: string | null = null;

	while (true) {
		console.log(`Fetching page ${pageNum}...`);
		const text =
			pageNum === 1
				? await page.evaluate(async (u) => {
						const r = await fetch(u);
						return r.text();
					}, baseUrl)
				: await fetchWithNextToken(page, baseUrl, nextToken!, config.pageSize);

		const places = parsePlaces(text);
		if (places.length === 0) break;
		allPlaces.push(...places);

		nextToken = extractNextCursor(text);
		console.log(`  Got ${places.length} (total: ${allPlaces.length})`);

		if (!nextToken) break;
		pageNum++;
	}

	// Deduplicate by URL (same name + coords = true duplicate)
	const seen = new Set<string>();
	const uniquePlaces = allPlaces.filter((p) => {
		if (!p.name) return false; // drop entries with no name
		if (seen.has(p.url)) return false;
		seen.add(p.url);
		return true;
	});

	const dupeCount = allPlaces.length - uniquePlaces.length;
	if (dupeCount > 0)
		console.log(`Removed ${dupeCount} duplicates/unnamed entries`);

	const destPlaces = uniquePlaces.filter((p) =>
		isInBounds(p.coordinates.lat, p.coordinates.lng),
	);

	fs.mkdirSync("tmp", { recursive: true });

	// Overwriting a much larger previous extraction usually means the wrong list
	// was scraped, which would silently destroy the run's input file.
	const destFile = `tmp/${destSlug}-places.json`;
	if (fs.existsSync(destFile)) {
		const previous = readJsonFile<SavedPlace[]>(destFile);
		if (destPlaces.length < previous.length / 2) {
			const backup = `${destFile}.bak`;
			fs.copyFileSync(destFile, backup);
			console.warn(
				`\n⚠  Extracted ${destPlaces.length} places, but ${destFile} had ${previous.length}.`,
			);
			console.warn(`   Previous file backed up to ${backup}.`);
			console.warn(
				`   If you expected more, check that "${config.sourceList}" is the right list.`,
			);
		}
	}

	fs.writeFileSync("tmp/places.json", JSON.stringify(uniquePlaces, null, 2));
	fs.writeFileSync(destFile, JSON.stringify(destPlaces, null, 2));

	console.log(`\nTotal: ${uniquePlaces.length} places`);
	console.log(`${config.destList}: ${destPlaces.length} places`);
	console.log("→ tmp/places.json");
	console.log(`→ tmp/${destSlug}-places.json`);

	await browser.close();
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});

import { SavedPlace } from "./types";

export interface MoveOptions {
	inputFile: string;
	limit: number;
	dryRun: boolean;
	retryFailed: boolean;
	notesOnly: boolean;
}

/**
 * Build a resume-safe identity for a saved place.
 *
 * Google Maps currently omits addresses for most getlist entries, so name +
 * address alone collapses separate branches of the same business. Name plus
 * rounded coordinates distinguishes those branches and remains stable if an
 * address appears or disappears in a later extraction.
 */
export function placeKey(place: SavedPlace): string {
	const name = place.name.normalize("NFC").trim();
	const { lat, lng } = place.coordinates;
	return `${name}|||${lat.toFixed(6)},${lng.toFixed(6)}`;
}

/**
 * Ordered search URLs to try for a saved place.
 *
 * 1. `?cid=` — Google's own id for the place. Lands directly on the card and
 *    keeps working after a place is renamed, so it is tried first whenever the
 *    getlist entry carried one.
 * 2. The name search recorded at extraction time.
 * 3. `name near lat,lng`, which pins the query to the saved location. A plain
 *    name search resolves the wrong place for generic names — "Pomona"
 *    redirects to Pomona, CA no matter which viewport the `@` segment asks for.
 * 4. A bare `lat,lng` search, which drops a raw pin. This only finds the saved
 *    entry when it is itself a coordinate pin rather than a named POI.
 */
export function placeSearchUrls(place: SavedPlace): string[] {
	const { lat, lng } = place.coordinates;
	return [
		...(place.cid ? [`https://www.google.com/maps?cid=${place.cid}`] : []),
		place.url,
		`https://www.google.com/maps/search/${encodeURIComponent(`${place.name} near ${lat},${lng}`)}/@${lat},${lng},17z`,
		`https://www.google.com/maps/search/${lat},${lng}/@${lat},${lng},18z`,
	];
}

/**
 * Normalize a place name for matching against a rendered list row.
 *
 * Google stores curly apostrophes in the getlist payload but renders straight
 * ones in the list view, so a literal comparison silently misses those rows.
 */
export function normalizePlaceName(name: string): string {
	return name
		.normalize("NFC")
		.replace(/[\u2018\u2019\u02bc]/g, "'")
		.replace(/[\u201c\u201d]/g, '"')
		.replace(/\s+/g, " ")
		.trim();
}

export function listNamesEqual(actual: string, expected: string): boolean {
	const normalize = (value: string) =>
		value.normalize("NFC").trim().replace(/\s+/g, " ");
	return normalize(actual) === normalize(expected);
}

export function extractMapsCoordinates(
	href: string,
): SavedPlace["coordinates"] | null {
	const match = href.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
	if (!match) return null;
	return { lat: Number(match[1]), lng: Number(match[2]) };
}

export function coordinateDistanceSquared(
	first: SavedPlace["coordinates"],
	second: SavedPlace["coordinates"],
): number {
	return (first.lat - second.lat) ** 2 + (first.lng - second.lng) ** 2;
}

export function removeFailedPlace(
	failed: SavedPlace[],
	succeeded: SavedPlace,
): SavedPlace[] {
	const succeededKey = placeKey(succeeded);
	return failed.filter((place) => placeKey(place) !== succeededKey);
}

export function parseMoveOptions(
	args: string[],
	defaultInputFile: string,
): MoveOptions {
	const inputFile =
		args.find((arg) => arg.startsWith("--input="))?.slice("--input=".length) ||
		defaultInputFile;
	const rawLimit = args
		.find((arg) => arg.startsWith("--limit="))
		?.slice("--limit=".length);
	const parsedLimit =
		rawLimit === undefined ? Infinity : Number.parseInt(rawLimit, 10);
	const limit =
		Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : Infinity;

	return {
		inputFile,
		limit,
		dryRun: args.includes("--dry-run"),
		retryFailed: args.includes("--retry"),
		notesOnly: args.includes("--notes-only"),
	};
}

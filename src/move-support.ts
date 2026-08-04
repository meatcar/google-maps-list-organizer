import { SavedPlace } from "./types";

export interface MoveOptions {
	inputFile: string;
	limit: number;
	dryRun: boolean;
	retryFailed: boolean;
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
	};
}

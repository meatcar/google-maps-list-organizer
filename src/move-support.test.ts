import assert from "node:assert/strict";
import test from "node:test";
import {
	extractMapsCoordinates,
	listNamesEqual,
	parseMoveOptions,
	placeKey,
	normalizePlaceName,
	placeSearchUrls,
	removeFailedPlace,
} from "./move-support";
import { SavedPlace } from "./types";

function savedPlace(overrides: Partial<SavedPlace> = {}): SavedPlace {
	return {
		name: "Ramen Isshin",
		note: "",
		address: "",
		url: "https://example.test/place",
		coordinates: { lat: 43.6473208, lng: -79.4023734 },
		...overrides,
	};
}

test("placeKey distinguishes branches when Google omits their addresses", () => {
	const collegeStreet = savedPlace();
	const queenStreet = savedPlace({
		coordinates: { lat: 43.6564561, lng: -79.4069842 },
	});

	assert.notEqual(placeKey(collegeStreet), placeKey(queenStreet));
});

test("placeKey normalizes coordinate precision for stable resume keys", () => {
	const original = savedPlace();
	const insignificantCoordinateNoise = savedPlace({
		coordinates: { lat: 43.6473208001, lng: -79.4023733999 },
	});

	assert.equal(placeKey(original), placeKey(insignificantCoordinateNoise));
});

test("placeKey stays stable when Google starts or stops returning an address", () => {
	const withoutAddress = savedPlace({ address: "" });
	const withAddress = savedPlace({
		address: "Ramen Isshin, 421 College St, Toronto, ON",
	});

	assert.equal(placeKey(withoutAddress), placeKey(withAddress));
});

test("listNamesEqual does not confuse a source list with a prefixed destination name", () => {
	assert.equal(listNamesEqual("Want to go", "Want to go"), true);
	assert.equal(listNamesEqual("Want to go Tokyo", "Want to go"), false);
});

test("extractMapsCoordinates reads coordinates from a Maps place result link", () => {
	const href =
		"https://www.google.com/maps/place/Pizza+Pizza/data=!4m7!3m6!1sabc!8m2!3d43.643638!4d-79.391872!16sxyz";

	assert.deepEqual(extractMapsCoordinates(href), {
		lat: 43.643638,
		lng: -79.391872,
	});
});

test("placeSearchUrls tries the recorded name search first without a cid", () => {
	const [first] = placeSearchUrls(savedPlace());

	assert.equal(first, "https://example.test/place");
});

test("placeSearchUrls prefers the cid url, which survives a place being renamed", () => {
	const withCid = savedPlace({ cid: "2748316706714099311" });
	const urls = placeSearchUrls(withCid);

	assert.equal(urls[0], "https://www.google.com/maps?cid=2748316706714099311");
	assert.equal(urls[1], "https://example.test/place");
	assert.equal(urls.length, placeSearchUrls(savedPlace()).length + 1);
});

test("placeSearchUrls falls back to a location-pinned search for ambiguous names", () => {
	// A bare "Pomona" search resolves to Pomona, CA regardless of the map viewport.
	const pomona = savedPlace({
		name: "Pomona",
		coordinates: { lat: 44.0056629, lng: -77.8866009 },
	});

	assert.equal(
		placeSearchUrls(pomona).at(-2),
		"https://www.google.com/maps/search/Pomona%20near%2044.0056629%2C-77.8866009/@44.0056629,-77.8866009,17z",
	);
});

test("placeSearchUrls falls back to a raw coordinate pin for unnamed places", () => {
	const droppedPin = savedPlace({
		name: "Dropped pin",
		coordinates: { lat: 43.242744, lng: -80.682655 },
	});

	assert.equal(
		placeSearchUrls(droppedPin).at(-1),
		"https://www.google.com/maps/search/43.242744,-80.682655/@43.242744,-80.682655,18z",
	);
});

test("removeFailedPlace clears a successful retry without removing other failures", () => {
	const pizza = savedPlace({ name: "Pizza Pizza" });
	const ramen = savedPlace({ name: "Ramen Isshin" });

	assert.deepEqual(removeFailedPlace([pizza, ramen], pizza), [ramen]);
});

test("parseMoveOptions accepts an explicitly reviewed input file", () => {
	const options = parseMoveOptions(
		["--input=tmp/tokyo-wtg-reviewed.json", "--limit=5", "--dry-run"],
		"tmp/tokyo-wtg-places.json",
	);

	assert.deepEqual(options, {
		inputFile: "tmp/tokyo-wtg-reviewed.json",
		limit: 5,
		dryRun: true,
		retryFailed: false,
		notesOnly: false,
	});
});

test("parseMoveOptions uses the generated bounding-box file by default", () => {
	const options = parseMoveOptions([], "tmp/tokyo-wtg-places.json");

	assert.equal(options.inputFile, "tmp/tokyo-wtg-places.json");
	assert.equal(options.limit, Infinity);
});

test("normalizePlaceName matches curly and straight apostrophes", () => {
	// getlist stores U+2019; the rendered list row uses U+0027.
	assert.equal(
		normalizePlaceName("Janchenko\u2019s Bakery"),
		normalizePlaceName("Janchenko's Bakery"),
	);
});

test("normalizePlaceName collapses whitespace without merging distinct names", () => {
	assert.equal(normalizePlaceName("  Gus   Tacos "), "Gus Tacos");
	assert.notEqual(
		normalizePlaceName("Gus Tacos"),
		normalizePlaceName("Gus Taco"),
	);
});

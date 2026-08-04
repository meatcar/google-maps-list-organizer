# Google Maps List Organizer

Bulk-move saved places between Google Maps lists by city.

**Use case:** You have thousands of places in "Want to go" and want to split them into city-specific lists like "Seoul WTG", "Taipei WTG", etc. — without clicking through each one manually.

## How it works

1. Connects to your real Chrome via remote debugging (no credentials stored)
2. Intercepts Google Maps' internal API request to fetch all your saved places
3. Filters by city using a configurable lat/lng bounding box
4. Automates moving matching places to a destination list via the Maps UI

## Prerequisites

- Node.js 18+
- pnpm
- Google Chrome

## Setup

```bash
pnpm install
cp config.local.example.json config.local.json
```

Then edit `config.local.json` with your list names and bounds. The file is
gitignored, so your personal settings stay out of commits.

## Usage

**Step 1 — Launch Chrome with remote debugging:**
```bash
pnpm run launch-chrome          # visible, for initial Google login
pnpm run launch-chrome-headless # no window or focus stealing, after login
```
Both modes use the same session in `.chrome-session/` and cannot run simultaneously. Use `pnpm run stop-chrome` before switching modes and `pnpm run chrome-status` to check the current process. Sign into Google Maps in visible mode once; later runs can use headless mode.

**Step 2 — Create your destination list** manually in Google Maps (e.g. "Tokyo WTG").

**Step 3 — Extract:**
```bash
pnpm extract
```
Navigates to your source list, captures all places via the internal API, and writes:
- `tmp/places.json` — all saved places with coordinates and notes
- `tmp/{dest-list}-places.json` — places within the configured bounding box

**Step 4 — Move:**
```bash
pnpm move
```
Moves each matching place from the source list to the destination list via the Maps UI. Progress is saved to `tmp/progress.json` after each move — safe to interrupt and resume. Resume keys use the normalized place name plus rounded coordinates, so separate branches remain distinct even when Google omits their addresses. Failed places are written to `tmp/failed.json`.

Notes are written in a single pass over the destination list once the moves are done — that list view is the only place Maps lets you edit them.

**Options:**
```bash
pnpm move --limit=5                         # process only 5 places (for testing)
pnpm move --dry-run                         # navigate without making changes
pnpm move --retry                           # retry previously failed places (skipped by default)
pnpm move --notes-only                      # only write notes, for places already moved
pnpm move --input=tmp/reviewed-places.json  # use a manually reviewed/filtered input file
```

**Switching to a new city?** Update `config.local.json`, then clear progress before re-running:
```bash
pnpm reset
```

## Configuration

Edit `config.local.json` (gitignored — copy it from `config.local.example.json`):

```json
{
  "sourceList": "Want to go",
  "destList": "Tokyo WTG",
  "bounds": "tokyo",
  "pageSize": 500
}
```

Every key is optional; anything you omit falls back to the defaults in
`src/config.ts`. `bounds` accepts either a preset name from `BOUNDS` or an
inline object:

```json
{ "bounds": { "latMin": 35.55, "latMax": 35.82, "lngMin": 139.60, "lngMax": 139.92 } }
```

Built-in presets are in `BOUNDS` — pick one or define your own. Visualize any bounding box at [bboxfinder.com](http://bboxfinder.com).

## Performance

**~91% success rate** tested across Seoul, Hong Kong, and Taiwan (~400 places). 

## Why this exists

Google Maps has no built-in way to bulk move saved places between lists, organize pins by city, or split a large "Want to Go" list into smaller city-specific lists. If you've ever saved hundreds of places across multiple cities and wanted to reorganize them without clicking through each one manually — this tool does that.

**Related searches that land here:** bulk move Google Maps pins · organize Google Maps saved places · split Want to Go list by city · Google Maps list management · export Google Maps saved places · move pins between Google Maps lists · Google Maps bulk edit saved places

## Project status

See [PROJECT.md](PROJECT.md) for full architecture details.

export type ChromeMode = "visible" | "headless";

export const CDP_PORT = 9222;
export const CDP_ENDPOINT = `http://127.0.0.1:${CDP_PORT}`;

export function buildChromeArgs(
	mode: ChromeMode,
	profilePath: string,
	port = CDP_PORT,
): string[] {
	const args = [
		`--remote-debugging-port=${port}`,
		`--user-data-dir=${profilePath}`,
		"--no-first-run",
		"--window-size=1920,1080",
	];

	if (mode === "headless") args.push("--headless=new");
	args.push("https://www.google.com/maps");
	return args;
}

export function chromeExecutableCandidates(
	platform: NodeJS.Platform,
): string[] {
	if (platform === "darwin") {
		return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
	}
	if (platform === "win32") {
		return [
			"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
			"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
		];
	}
	return ["chromium", "google-chrome-stable", "google-chrome"];
}

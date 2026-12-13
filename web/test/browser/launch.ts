import { type Browser, chromium, type Page, webkit } from "playwright";

/** `BROWSER=webkit` runs the tests in Safari's engine. */
export const isWebkit = process.env.BROWSER === "webkit";
export const launch = (): Promise<Browser> => (isWebkit ? webkit.launch() : chromium.launch({ args: ["--enable-unsafe-swiftshader"] }));

/** Playwright's WebKit reports a file picker opened with `click()` only. */
export async function reportPicker(page: Page): Promise<void> {
	if (isWebkit) await page.addInitScript(() => void (HTMLInputElement.prototype.showPicker = HTMLInputElement.prototype.click));
}

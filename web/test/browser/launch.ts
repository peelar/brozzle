import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium, type Page, webkit } from "playwright";

/** The engines are installed with `npm run engines` and `npm run cad`. Without one its tests are skipped. */
export const without = (engine: string) => !existsSync(join(import.meta.dirname, "../../../engines", engine, "pin.json")) && `${engine} isn't installed`;

/** `BROWSER=webkit` runs the tests in Safari's engine. */
export const isWebkit = process.env.BROWSER === "webkit";
/** A name for the test server that browsers don't trust without HTTPS, unlike `localhost`. */
export const ELSEWHERE = "studio.test";
export const launch = (): Promise<Browser> =>
	isWebkit ? webkit.launch() : chromium.launch({ args: ["--enable-unsafe-swiftshader", `--host-resolver-rules=MAP ${ELSEWHERE} 127.0.0.1`] });

/** Opens the menu that holds the views, the chats and the settings on a phone, and waits until it stands still. */
export async function openMenu(page: Page): Promise<void> {
	await page.getByRole("button", { name: "Menu" }).click();
	await page.waitForFunction(() => document.querySelector(".menu")?.getBoundingClientRect().left === 0);
}

/** Playwright's WebKit reports a file picker opened with `click()` only. */
export async function reportPicker(page: Page): Promise<void> {
	if (isWebkit)
		await page.addInitScript(() => {
			HTMLInputElement.prototype.showPicker = function () {
				this.click();
			};
		});
}

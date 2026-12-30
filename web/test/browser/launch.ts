import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type BrowserContext, type BrowserContextOptions, chromium, type Page, webkit } from "playwright";

/** The engines are installed with `npm run engines` and `npm run cad`. Without one its tests are skipped. */
export const without = (engine: string) => !existsSync(join(import.meta.dirname, "../../../engines", engine, "pin.json")) && `${engine} isn't installed`;

export const isWebkit = process.env.BROWSER === "webkit";
/** A name for the test server that browsers don't trust without HTTPS, unlike `localhost`. */
export const ELSEWHERE = "studio.test";
const args = ["--enable-unsafe-swiftshader", `--host-resolver-rules=MAP ${ELSEWHERE} 127.0.0.1`];
export const launch = (): Promise<Browser> => (isWebkit ? webkit.launch() : chromium.launch({ args }));
/** A browser with a profile on disk, as people have. Contexts of `launch` are private tabs, and Safari empties the caches of those on a reload. */
export const launchProfile = (options: BrowserContextOptions): Promise<BrowserContext> =>
	isWebkit ? webkit.launchPersistentContext("", options) : chromium.launchPersistentContext("", { ...options, args });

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

// One job followed across the tabs, and designs changed, sliced and shared in the browser. Screenshots go to web/screenshots.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { type Browser, type Locator, type Page } from "playwright";
import type { Design } from "../../../src/api.ts";
import { close, open } from "./fake-server.ts";
import { launch, openMenu, reportPicker, without } from "./launch.ts";

const SHOTS = join(import.meta.dirname, "../../screenshots");
const FIXTURES = join(import.meta.dirname, "../../verify/fixtures");
let browser: Browser;
let url: string;

before(async () => {
	mkdirSync(SHOTS, { recursive: true });
	url = await open();
	browser = await launch();
});
after(async () => {
	await browser?.close();
	close();
});

const fake = async <T = unknown>(path: string): Promise<T> => (await fetch(`${url}/fake/${path}`)).json() as Promise<T>;
const posts = async (path: string) => (await fake<string[]>("log")).filter((line) => line === `POST /api/${path}`).length;

for (const [step, noStill] of [
	["Viewer download", false],
	["WebGL2 startup", false],
	["STL download", true],
	["STL parsing", false],
] as const) {
	it(`shows a usable preview and retries after ${step}`, async () => {
		await fake("reset");
		const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
		try {
			const design = "/designs/headphone-hook?v=2";
			const model = page.getByRole("img", { name: "Headphone hook v2 in 3D" }).and(page.locator('[data-triangles="12"]'));
			const stl = "**/api/designs/hh/2/model.stl";
			const viewer = "**/assets/OrbitControls-*.js";
			if (step === "Viewer download") await page.route(viewer, (route) => route.fulfill({ status: 503 }));
			if (step === "WebGL2 startup") {
				await page.addInitScript(() => {
					const getContext = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "getContext")!.value as typeof HTMLCanvasElement.prototype.getContext;
					HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: unknown) {
						return type === "webgl2" && !sessionStorage.getItem("allow-webgl") ? null : getContext.call(this, type, options);
					} as typeof getContext;
				});
			}
			if (step === "STL download") await page.route(stl, (route) => route.fulfill({ status: 404 }));
			if (step === "STL parsing") await page.route(stl, (route) => route.fulfill({ contentType: "model/stl", body: "bad STL" }));
			if (noStill) {
				await page.route("**/api/designs", async (route) => {
					const response = await route.fetch();
					const designs = (await response.json()) as { id: string; versions: { pictures: string[] }[] }[];
					for (const version of designs.find(({ id }) => id === "headphone-hook")!.versions) version.pictures = [];
					await route.fulfill({ response, json: designs });
				});
			}
			await page.goto(url + design);
			const retry = page.getByRole("button", { name: "Retry 3D" });
			await retry.waitFor();
			if (noStill) {
				await page.getByText("3D preview unavailable.").waitFor();
				assert.equal(await page.getByRole("button", { name: "Mark up" }).count(), 0);
			} else {
				const first = page.getByRole("button", { name: "View 1 of 2", pressed: true }).locator("img");
				const shown = page.getByRole("button", { name: "Enlarge the picture" }).locator("img");
				assert.equal(await shown.getAttribute("src"), await first.getAttribute("src"));
				if (step === "STL parsing") {
					await page.getByRole("button", { name: "Mark up" }).click();
					await page.getByRole("region", { name: "Mark up" }).locator("canvas").waitFor();
					await page.getByRole("button", { name: "Cancel" }).click();
				}
			}
			await page.unroute(viewer);
			await page.unroute(stl);
			await page.evaluate(() => sessionStorage.setItem("allow-webgl", "1"));
			const fetched = page.waitForResponse(
				(response) =>
					response.ok() && (step === "Viewer download" ? /\/OrbitControls-.*\.js$/.test(response.url()) : response.url().endsWith("/hh/2/model.stl")),
			);
			await retry.click();
			await fetched;
			await model.waitFor();
			assert.equal(page.url(), url + design);
			assert.equal(await retry.count(), 0);
			await page.reload();
			await model.waitFor();
			await page.getByRole("button", { name: "Design actions" }).click();
			await page.getByText(new RegExp(`Last 3D preview failure on this device.*${step}`)).waitFor();
		} finally {
			// Closing the page under a route that is still answering would throw.
			await page.unrouteAll({ behavior: "wait" });
			await page.context().close();
		}
	});
}

/** The agent made a scene of v2 of the headphone hook and of v1 of the cable box, with a screw that is bought for it. */
async function withScenes(page: Page) {
	const id = "e".repeat(32);
	const scene = {
		id,
		createdAt: new Date().toISOString(),
		setting: "table",
		beside: "pencil",
		stands: [0, 0, 0],
		printed: [{ name: "Hook", color: "#5b8fb0", layers: [0, 0, 1] }],
		bought: [{ name: "Screw", shape: "cylinder", size: [8, 8, 4], color: "#cccccc", at: [[15, 10, 4]] }],
		warnings: ["Screw is 3 mm away from everything else."],
	};
	await page.route("**/api/designs", async (route) => {
		if (route.request().method() !== "GET") return route.fallback();
		const response = await route.fetch();
		const designs = (await response.json()) as { id: string }[];
		await route.fulfill({
			response,
			json: designs.map((design) =>
				design.id === "headphone-hook" || design.id === "cable-box"
					? { ...design, scenes: [{ ...scene, design: design.id, version: design.id === "cable-box" ? 1 : 2 }] }
					: design,
			),
		});
	});
	await page.route(`**/api/scenes/${id}/0.stl`, async (route) => route.fulfill({ response: await route.fetch({ url: `${url}/api/designs/hh/v2/model.stl` }) }));
}

it("shows the model, or else a picture of it, where the scene of a version can't be drawn", async () => {
	await fake("reset");
	const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
	try {
		await withScenes(page);
		// No WebGL at all, so neither the scene nor the model is drawn.
		await page.addInitScript(() => {
			for (const kind of [HTMLCanvasElement, OffscreenCanvas]) {
				const getContext = kind.prototype.getContext as (this: unknown, type: string, options?: unknown) => unknown;
				kind.prototype.getContext = function (this: unknown, type: string, options?: unknown) {
					return type === "webgl2" ? null : getContext.call(this, type, options);
				} as never;
			}
		});
		await page.goto(`${url}/designs/headphone-hook?v=2`);
		await page.getByRole("button", { name: "Retry 3D" }).waitFor();
		await page.getByRole("button", { name: "View 1 of 2", pressed: true }).waitFor();
		assert.equal(await page.getByText("This browser can’t show 3D.").count(), 0);
		// Who asks for the scene is told why it isn't there.
		await page.getByRole("button", { name: "View in use" }).click();
		await page.getByText("This browser can’t show 3D.").waitFor();
	} finally {
		await page.unrouteAll({ behavior: "wait" });
		await page.context().close();
	}
});

for (const [label, viewport, mobile] of [
	["phone", { width: 390, height: 844 }, true],
	["desktop", { width: 1440, height: 900 }, false],
] as const) {
	describe(label, () => {
		let page: Page;
		let crashes: string[];
		beforeEach(async () => {
			const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: mobile ? 2 : 1, acceptDownloads: true });
			page = await context.newPage();
			await reportPicker(page);
			page.setDefaultTimeout(10_000);
			crashes = [];
			page.on("pageerror", ({ message }) => crashes.push(message));
			page.on("console", (message) => message.type() === "error" && /Content Security Policy/.test(message.text()) && crashes.push(message.text()));
		});
		afterEach(async () => {
			await page.context().close();
			assert.deepEqual(crashes, []);
		});

		async function start(path = "/", ...setup: string[]) {
			await fake("reset");
			for (const step of setup) await fake(step);
			await page.goto(url + path);
		}
		const shot = async (name: string) => {
			await page.waitForTimeout(250);
			const overflow = await page.evaluate(() => document.documentElement.scrollWidth - screen.width);
			assert.ok(overflow <= 0, `the page is ${overflow} px too wide`);
			await page.screenshot({ path: join(SHOTS, `${label}-${name}.png`) });
		};
		const tab = (name: string) => page.getByRole("navigation", { name: "Views" }).getByRole("link", { name });
		/** Goes to a view. On a phone by its menu, or straight there from a page with a back arrow, which has no menu. */
		const visit = async (name: string) => {
			if (mobile && (await page.locator(".bar .back").count())) return page.locator(".rail").getByText(name, { exact: true }).dispatchEvent("click");
			if (mobile) await openMenu(page);
			await tab(name).click();
			await page.locator(".menu").waitFor({ state: "detached" });
		};
		const shown = async (selector: string) => {
			if (mobile) await openMenu(page);
			const texts = await page.locator(`.side:visible ${selector}`).allTextContents();
			if (mobile) await page.keyboard.press("Escape");
			await page.locator(".menu").waitFor({ state: "detached" });
			return texts;
		};
		const tabs = () => shown("nav[aria-label=Views] .label");
		const cards = () => page.locator(".approval");
		/** Opens a chat from the list, which a phone has in its menu. */
		const openChat = async (title: string) => {
			if (mobile) await openMenu(page);
			await page.locator(".chat-link:visible").filter({ hasText: title }).click();
			await page.locator(".menu").waitFor({ state: "detached" });
			await page.locator(".log").waitFor();
		};
		const heading = (name: string) => page.getByRole("heading", { level: 1, name }).waitFor();
		const model = (triangles = "12") => page.locator(`.model-view canvas[data-triangles="${triangles}"]`).waitFor();
		const small = () =>
			page.evaluate(() =>
				[...document.querySelectorAll("button, input:not([type=checkbox]), select, main a:not(h2 a, .credit a)")]
					.filter((element) => element.checkVisibility())
					.map((element) => ({ element, box: element.getBoundingClientRect() }))
					.filter(({ box }) => box.height < 43.5 || box.width < 43.5)
					.map(({ element, box }) => `${element.className || element.textContent} ${Math.round(box.width)}x${Math.round(box.height)}`),
			);

		it("carries one message to the approval card, and shows the same job on every tab", async () => {
			await start("/", "reset?hold-slice");
			assert.deepEqual(await tabs(), [...(mobile ? [] : ["New chat"]), "Projects", "Printing"]);
			const box = page.getByLabel("Message", { exact: true });
			await box.fill("Design a cable hook and print it");
			const steps = await page.evaluateHandle(() => {
				const seen: string[] = [];
				new MutationObserver((changes) => {
					for (const { target } of changes) seen.push((target as HTMLElement).dataset.step!);
				}).observe(document.body, { subtree: true, attributeFilter: ["data-step"] });
				return seen;
			});
			await page.locator(".send").click();
			await page.locator(".chat-design .job-link", { hasText: "Live, 2 dimensions" }).waitFor();
			const chat = page.url();
			assert.match(chat, /\/chats\/\d+$/);
			// The design came in one go. It is shown in the chat as it was built.
			await page.locator('.chat-design canvas[data-step="3"]').waitFor();
			assert.deepEqual(await steps.jsonValue(), ["1", "2", "3"]);
			if (mobile) assert.equal(await page.locator(".menu-button").getAttribute("aria-label"), "Menu");
			await shot("job-designing");
			await box.fill("and make it blue");

			await visit("Projects");
			await page.locator(".job-link", { hasText: "Cable hook" }).click();
			await page.waitForURL(`${chat}/draft`);
			await model();
			assert.equal(await page.getByLabel("Message", { exact: true }).inputValue(), "and make it blue");
			await shot("job-draft");

			await page.locator(".draft-words").click();
			const cutting = page.getByRole("link", { name: /Cable hook v1\s*Slicing/ });
			await cutting.waitFor();
			assert.deepEqual(await shown(".badge"), [], "slicing must not show printing progress");
			await cutting.click();
			await heading("Print job");
			await page.getByRole("progressbar", { name: "Slicing progress" }).and(page.locator('[aria-valuenow="90"]')).waitFor();
			assert.equal(await page.getByRole("slider", { name: "Layer" }).count(), 0, "there are no layers to preview yet");
			await shot("job-slicing");
			await fake("finish-slice");
			await page.getByText("24 min", { exact: true }).waitFor();
			await page.getByRole("button", { name: "Layers", exact: true }).click();
			await page.getByText("Layer 11 of 20").waitFor();
			await page.getByText("2 prints need your OK").click();

			await page.waitForURL(chat);
			await page.locator(".chat-design .job-link", { hasText: "v1 · 40 × 20 × 4 mm" }).waitFor();
			await page.locator(".job-link", { hasText: "24 min, 6.2 g" }).waitFor();
			assert.equal(await box.inputValue(), "and make it blue");
			await page.getByRole("region", { name: "Print Cable hook v1" }).getByRole("button", { name: "Plate is clear, print it" }).waitFor();
			assert.equal(await cards().count(), 1);
			// The large design above the card doesn't push its buttons out of sight.
			const [button, log] = await Promise.all([cards().locator(".primary").boundingBox(), page.locator(".log").boundingBox()]);
			assert.ok(button!.y >= log!.y && button!.y + button!.height <= log!.y + log!.height);
			await shot("job-approval");
			// Looking around started nothing, stopped nothing and approved nothing.
			assert.equal(await posts("messages"), 1);
			assert.equal(await posts("stop"), 0);
			assert.equal(await posts("decisions"), 0);
			await page.locator(".job-link", { hasText: "24 min, 6.2 g" }).click();
			await page.locator(".print-page", { hasText: "Cable hook v1" }).waitFor();
			await page.goBack();
			const approval = page.getByRole("region", { name: "Print Cable hook v1" });
			await approval.click({ position: { x: 20, y: 100 } });
			await page.waitForURL("**/prints/jobs/42");
			await approval.getByRole("heading", { name: "Cable hook v1" }).waitFor();
			assert.equal(await approval.getByRole("link", { name: "Open design: Cable hook v1" }).getAttribute("href"), "/designs/cable-hook?v=1");
			await page.getByRole("button", { name: "Layers", exact: true }).click();
			await page.getByText("Layer 11 of 20").waitFor();
			const gcode = page.getByRole("link", { name: "G-code", exact: true });
			assert.equal(await gcode.getAttribute("href"), "api/gcode/91");
			await page.reload();
			await approval.getByRole("button", { name: "Plate is clear, print it" }).waitFor();
			assert.equal(await posts("queue/prepare"), 0);
			assert.equal(await posts("queue/add"), 0);
			assert.equal(await posts("decisions"), 0);
			await shot("job-detail-awaiting-approval");
			await approval.getByRole("button", { name: "Plate is clear, print it" }).click();
			await approval.locator('[role="progressbar"][aria-valuenow="8"]').waitFor();
			await shot("job-detail-printing");
			await page.locator(".bar .back").click();
			await page.waitForURL(chat);
			await approval.click();
			await page.waitForURL("**/prints/jobs/42");
			await approval.getByRole("progressbar", { name: "Print progress" }).waitFor();
			assert.equal(await gcode.getAttribute("href"), "api/gcode/91");
			assert.equal(await posts("decisions"), 1);
		});

		it("keeps the open design, the work and the card of each chat to that chat", async () => {
			await start("/", "open?chat=7");
			const box = page.getByLabel("Message", { exact: true });
			const span = page.getByLabel("span", { exact: true });
			await box.fill("Design a cable hook and print it");
			await page.locator(".send").click();
			await page.locator(".job-link", { hasText: "Live" }).waitFor();
			const chat = page.url();

			await openChat("25 mm desk");
			await page.getByText("Version 3 is ready").waitFor();
			assert.doesNotMatch((await shown(".badge")).join(), /Live/);
			assert.equal(await page.locator(".log .job-link", { hasText: /Live|Cable hook/ }).count(), 0);
			await visit("Projects");
			assert.equal(await page.locator(".job-link", { hasText: "Cable hook" }).count(), 0);
			await page.locator(".job-link", { hasText: "Wall plate" }).click();
			await page.waitForURL("**/chats/7/draft");
			await page.getByRole("button", { name: "More span" }).click();
			await page.waitForFunction(() => (document.querySelector('input[aria-label="span"]') as HTMLInputElement).value === "31");
			await box.fill("for the wall");
			await shot("draft-elsewhere");

			// The card of the chat that is open goes first.
			await page.getByText("2 prints need your OK").click();
			await page.waitForURL("**/chats/7");
			assert.equal(await page.locator(".log .job-link", { hasText: "Slicing" }).count(), 0);
			assert.equal(await cards().count(), 1);
			await page.getByRole("region", { name: "Print Headphone hook v3" }).getByRole("button", { name: "Not now" }).click();
			await cards().getByText("Declined").waitFor();

			// Reopening the event stream refreshes designs. Finish that request before leaving the document.
			const refreshed = () => page.waitForEvent("requestfinished", (request) => request.url() === `${url}/api/designs`);
			const firstRefresh = refreshed();
			await page.locator(".notice", { hasText: "A print needs your OK" }).click();
			await page.waitForURL(chat);
			await firstRefresh;
			await page.getByRole("region", { name: "Print Cable hook v1" }).getByRole("button", { name: "Plate is clear, print it" }).waitFor();
			assert.equal(await cards().count(), 1);
			assert.equal(await box.inputValue(), "");
			assert.equal(await posts("decisions"), 1);
			await page.goto(`${chat}/draft`);
			await model();
			assert.equal(await span.inputValue(), "40");
			await page.goBack({ waitUntil: "networkidle" });
			const secondRefresh = refreshed();
			await openChat("25 mm desk");
			await page.getByText("Version 3 is ready").waitFor();
			await secondRefresh;
			assert.equal(await cards().count(), 0);
			await page.goto(`${url}/chats/99/draft`);
			await page.getByText("Chat missing").waitFor();
		});

		it("changes the agent's open design, and not while it works", async () => {
			await start("/chats/7/draft", "open?chat=7");
			await model();
			const canvas = await page.locator(".model-view canvas").elementHandle();
			await page.getByRole("button", { name: "More span" }).click();
			await page.waitForFunction(() => (document.querySelector('input[aria-label="span"]') as HTMLInputElement).value === "31");
			await page.getByRole("button", { name: "Back" }).click();
			await page.getByRole("button", { name: "Forward" }).and(page.locator(":enabled")).waitFor();
			assert.equal(await posts("draft"), 2);
			assert.ok(await canvas!.evaluate((canvas) => canvas.isConnected), "the view starts over on a change");
			assert.deepEqual(await small(), []);
			await fake("busy?chat=5");
			await page.waitForTimeout(200);
			assert.ok(await page.getByRole("button", { name: "More span" }).isEnabled(), "another chat is at work");
			await fake("busy?chat=7");
			await page.getByText("Checking the spool").waitFor();
			assert.ok(await page.getByRole("button", { name: "More span" }).isDisabled());
			assert.ok(await page.getByRole("button", { name: "Back" }).isDisabled());
			await shot("draft");
		});

		it("adjusts a design, keeps the changes across tabs and saves a version", async () => {
			await start("/designs/headphone-hook");
			await page.getByRole("link", { name: "Adjust" }).click();
			await heading("Adjust");
			await model();
			assert.ok(await page.getByRole("button", { name: "Save" }).isDisabled());
			for (let n = 0; n < 3; n++) await page.getByRole("button", { name: "More span" }).click();
			const span = page.getByLabel("span", { exact: true });
			assert.equal(await span.inputValue(), "33");
			await page.getByRole("button", { name: "Undo" }).click();
			await page.getByRole("button", { name: "Save" }).and(page.locator(":enabled")).waitFor();
			assert.equal(await span.inputValue(), "32");
			await shot("adjust");
			assert.deepEqual(await small(), []);

			await visit("Printing");
			await page.waitForURL("**/prints");
			await page.goBack();
			await model();
			assert.equal(await span.inputValue(), "32");
			await span.fill("wide");
			await span.press("Enter");
			await page.getByText("That isn't a number").waitFor();
			assert.equal(await span.inputValue(), "32");

			await page.getByRole("button", { name: "Save" }).click();
			await page.getByLabel("What changed").fill("Two wider");
			await shot("save");
			await page.locator(".popup").getByRole("button", { name: "Save" }).click();
			await page.waitForURL("**/designs/headphone-hook?v=4");
			await page.getByText("Two wider").first().waitFor();
			assert.equal(await posts("designs"), 1);
			// The version took over the design's own entry, so there is no older one to go back through.
			await page.goBack();
			await page.waitForURL((at) => at.pathname !== "/designs/headphone-hook");
		});

		it("doesn't save over a version that came in between", async () => {
			await start("/designs/headphone-hook/adjust?v=2");
			await model();
			await page.getByRole("button", { name: "More span" }).click();
			await page.getByRole("button", { name: "Save" }).and(page.locator(":enabled")).click();
			const other = { request: "from-elsewhere", design: "headphone-hook", base: 3, name: "Headphone hook", kind: "one-off", note: "Elsewhere", source: {} };
			await fetch(`${url}/api/designs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(other) });
			await page.locator(".popup").getByRole("button", { name: "Save" }).click();
			await page.getByText("v4 was saved since you opened v2.").waitFor();
			await page.getByRole("button", { name: "Save mine on top" }).click();
			await page.waitForURL("**/designs/headphone-hook?v=5");
		});

		it("goes back and forward through a design's versions on its page, and goes on from there", async () => {
			await start("/designs/headphone-hook");
			await model();
			const step = (name: string) => page.getByRole("group", { name: "Versions" }).getByRole("button", { name });
			assert.ok(await step("Forward").isDisabled());
			await step("Back to v2").click();
			await page.getByText("Wider opening for the 25 mm desk").waitFor();
			await step("Back to v1").click();
			await page.getByText("First shape.").waitFor();
			assert.ok(await step("Back").isDisabled());
			await step("Forward to v2").click();
			await page.getByText("Wider opening for the 25 mm desk").waitFor();
			await shot("design-back");
			// Its page opens on the version it is on now.
			await page.goto(`${url}/designs/headphone-hook`);
			await page.getByRole("button", { name: "Design version v2" }).waitFor();
			// A change is saved without a warning, and back leads to where it was made from.
			await page.goto(`${url}/designs/headphone-hook`);
			await page.getByRole("link", { name: "Adjust" }).click();
			await model();
			await page.getByRole("button", { name: "More span" }).click();
			await page.getByRole("button", { name: "Save" }).and(page.locator(":enabled")).click();
			await page.locator(".popup").getByRole("button", { name: "Save" }).click();
			await page.waitForURL("**/designs/headphone-hook?v=4");
			await step("Back to v2").waitFor();
			await page.getByRole("button", { name: "Design version v4" }).click();
			await page.getByRole("list", { name: "Versions" }).getByRole("button", { name: "v3" }).waitFor();
			await shot("design-versions");
			assert.deepEqual(await small(), []);
		});

		it("shows a version picked from the menu, and uses it only when told to", async () => {
			await start("/designs/headphone-hook");
			await model();
			const use = page.getByRole("button", { name: "Set as main version" });
			const pick = async (from: number, to: number) => {
				await page.getByRole("button", { name: `Design version v${from}` }).click();
				await page
					.getByRole("list", { name: "Versions" })
					.getByRole("button", { name: `v${to}` })
					.click();
				await page.getByRole("button", { name: `Design version v${to}` }).waitFor();
			};
			const listed = async (version: number) => {
				await page.goto(`${url}/designs/headphone-hook`);
				await page.getByRole("button", { name: `Design version v${version}` }).waitFor();
			};
			assert.equal(await use.count(), 0);
			await pick(3, 2);
			await use.waitFor();
			await shot("design-preview");
			await pick(2, 3);
			await use.waitFor({ state: "detached" });
			await pick(3, 2);
			await listed(3);

			await page.goto(`${url}/designs/headphone-hook?v=2`);
			await use.click();
			await use.waitFor({ state: "detached" });
			await listed(2);
		});

		it("goes back and forward on the design in the chat, and its page leads to the chat", async () => {
			await start("/chats/7");
			const card = page.locator(".chat-design[data-open]");
			await card.getByText("v3 · 62 × 40 × 48 mm").waitFor();
			await card.getByRole("button", { name: "Back to v2" }).click();
			await card.getByText("v2 · 62 × 40 × 44 mm").waitFor();
			await shot("chat-back");
			await card.getByRole("button", { name: "Forward to v3" }).click();
			await card.getByText("v3 · 62 × 40 × 48 mm").waitFor();
			await card.getByRole("button", { name: "Back to v2" }).click();
			await card.getByText("v2 · 62 × 40 × 44 mm").click();
			await page.waitForURL("**/designs/headphone-hook?v=2*");
			await page.getByRole("region", { name: "Selected version" }).getByRole("link", { name: "25 mm desk" }).click();
			await page.waitForURL("**/chats/7");
			await fake("busy?chat=7");
			await card.getByRole("button", { name: "Back to v1" }).and(page.locator(":disabled")).waitFor();
		});

		it("shows a version in use first where the agent made a scene of it, and every other one like a photo with a tap", async () => {
			await withScenes(page);
			// A canvas is 300 wide until the first picture of the saved shape is on it. Without a GPU that takes seconds, and longer
			// while the other tests draw too.
			const drawn = async (view: Locator) =>
				page.waitForFunction(
					(canvas) => (canvas as HTMLCanvasElement).width !== 300,
					await view.locator(".scene-view canvas:not([data-failed])").elementHandle(),
					{ timeout: 30_000 },
				);
			await start("/chats/7");
			const card = page.locator(".chat-design[data-open]");
			await card.getByText("v3 · 62 × 40 × 48 mm").waitFor();
			// Nobody made a scene of v3, so its model shows.
			await card.locator("canvas[data-triangles]").waitFor();
			// The agent made one of v2, with what is bought for it. That shows first.
			await card.getByRole("button", { name: "Back to v2" }).click();
			await drawn(card);
			await card.getByText("Not printed: Screw.").waitFor();
			assert.ok(await card.getByText("Screw is 3 mm away").isHidden());
			await card.getByText("Warnings (1)").click();
			await card.getByText("Screw is 3 mm away").waitFor();
			// What is said about a picture goes when the model shows.
			await card.getByRole("button", { name: "Show in 3D" }).click();
			await card.locator("canvas[data-triangles]").waitFor();
			assert.ok(await card.getByText("Not printed: Screw.").isHidden());
			assert.match((await card.getByRole("link", { name: "In use" }).getAttribute("href"))!, /headphone-hook\?v=2&.*view=use/);
			// v3 has a picture too, of the print as it is saved. That isn't in use, and it says what the gray is.
			await card.getByRole("button", { name: "Forward to v3" }).click();
			await card.getByRole("button", { name: "Show on a table" }).click();
			await drawn(card);
			await card.getByText("The AA battery is 50 mm long. Gray means no color was chosen.").waitFor();
			assert.equal(await card.getByRole("link", { name: "In use" }).count(), 0);
			// The design's page opens on the scene of v2 as well, and on the model of v3.
			await page.goto(`${url}/designs/headphone-hook?v=2`);
			await drawn(page.locator(".stage-view"));
			await page.getByText("The print has v2’s real shape.").waitFor();
			assert.equal(await page.getByRole("button", { name: "View in use" }).getAttribute("aria-pressed"), "true");
			await page.getByRole("button", { name: "Forward to v3" }).click();
			await page.locator(".stage-view canvas[data-triangles]").waitFor();
			// What the person picks stays from then on.
			await page.getByRole("button", { name: "View on a table" }).click();
			await page.getByText("The AA battery is 50 mm long.").waitFor();
			assert.equal(await page.getByText("Not printed: Screw.").count(), 0);
			// A version that is only looked at shows its own picture, and the design stays where it is.
			await page.getByRole("button", { name: "Design version v3" }).click();
			await page.getByRole("list", { name: "Versions" }).getByRole("button", { name: "v2" }).click();
			await page.locator(".stage-view .scene-view").waitFor();
			await page.getByText("The print has v2’s real shape.").waitFor();
			await page.getByText("Warnings (1)").click();
			await page.getByText("Screw is 3 mm away").waitFor();
			await page.getByRole("button", { name: "Set as main version" }).waitFor();
			await page.getByRole("button", { name: "View in 3D" }).click();
			await page.locator(".stage-view canvas[data-triangles]").waitFor();
			// The scene is of all plates together. One plate shows as it is saved.
			await page.goto(`${url}/designs/cable-box?v=1&view=use`);
			await page.getByText("Not printed: Screw.").waitFor();
			await page.getByRole("group", { name: "Plates" }).getByRole("button", { name: "Lid" }).click();
			await page.getByText("The AA battery is 50 mm long.").waitFor();
			assert.equal(await page.getByText("Not printed: Screw.").count(), 0);
			await drawn(page.locator(".stage-view"));
		});

		it("keeps the print preview of a job whose slicing left the recent list", async () => {
			const preview = page.locator(".print-page");
			for (const [path, file, settings] of [
				["/prints/history/queue-19", 1_000_019, /Standard.*Bambu PLA Basic @BBL P1S.*Bambu Lab P1S 0\.4 nozzle/],
				["/prints/jobs/41", 82, /PLA Basic, Jade White/],
			] as const) {
				await start(path, "older-slices");
				await page.getByRole("button", { name: "Layers", exact: true }).click();
				await preview.getByText("Layer 11 of 20").waitFor();
				assert.match((await preview.textContent())!, settings);
				assert.equal(await preview.getByRole("link", { name: "G-code", exact: true }).getAttribute("href"), `api/gcode/${file}`);
				await shot(`older-job-${file}`);
			}
		});

		it("opens the same version for printer preparation from an older preview", async () => {
			await start("/prints");
			await page
				.getByRole("region", { name: "Queue", exact: true })
				.getByRole("link", { name: /Headphone hook/ })
				.click();
			await page.waitForURL("**/prints/history/queue-21");
			assert.equal(await page.getByRole("link", { name: "G-code", exact: true }).getAttribute("href"), "api/gcode/82");
			await page.getByRole("link", { name: "Printing", exact: true }).last().click();
			if (mobile) await page.getByRole("button", { name: /Done/ }).click();
			await page
				.getByRole("region", { name: "Done", exact: true })
				.getByRole("link", { name: /Cable clip/ })
				.click();
			await page.waitForURL("**/prints/history/queue-19");
			assert.equal(await page.getByRole("link", { name: "G-code", exact: true }).getAttribute("href"), "api/gcode/1000019");
			await shot("job-detail-done");
			await page.getByRole("link", { name: "Printing", exact: true }).last().click();
			await heading("Printing");
			const previews = page.getByRole("list", { name: "Print previews" });
			assert.equal(await previews.count(), 0);
			await page.getByRole("link", { name: "New print", exact: true }).click();
			await heading("New print");
			if (!without("slicer")) await page.getByRole("region", { name: "Slice a design" }).waitFor();
			assert.equal(await previews.count(), 0);
			await page.goto(`${url}/chats/7`);
			await page.locator(".job-link", { hasText: "2 h 14 min, 38 g" }).click();
			await page.waitForURL("**/slicing?job=c3");
			// The design comes first. Its layers keep their place while the design shows again.
			await page.getByRole("link", { name: "Open design: Headphone hook v3" }).waitFor();
			assert.equal(await page.getByRole("slider", { name: "Layer" }).count(), 0);
			await page.getByRole("button", { name: "Layers", exact: true }).click();
			await page.getByText("Layer 11 of 20").waitFor();
			const lines = () => page.locator(".layers canvas").getAttribute("data-lines");
			assert.ok(Number(await lines()) > 0);
			await page.getByRole("slider", { name: "Layer" }).fill("0");
			await page.getByText("Layer 1 of 20").waitFor();
			await page.getByRole("button", { name: "Design", exact: true }).click();
			await page.getByText("Layer 1 of 20").waitFor({ state: "hidden" });
			await page.getByRole("button", { name: "Layers", exact: true }).click();
			await page.getByText("Layer 1 of 20").waitFor();
			await shot("slicing");
			assert.deepEqual(await small(), []);
			const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "G-code" }).click()]);
			assert.equal(download.suggestedFilename(), "headphone-hook_v3.gcode");
			await page.getByRole("link", { name: "Slice for printer" }).click();
			await page.waitForURL(/slicing\?design=headphone-hook&v=3/);
			await page.getByRole("combobox", { name: "Printer", exact: true }).waitFor();
			assert.equal(await posts("queue/add"), 0);
			assert.equal(await posts("queue/prepare"), 0);
			assert.equal(await posts("messages"), 0);
			assert.equal(await posts("decisions"), 0);
		});

		it("shows, sends and prepares one plate of a design that has several", async () => {
			await start("/designs/cable-box");
			const plates = page.getByRole("group", { name: "Plates" }).getByRole("button");
			await page.getByText("3 plates", { exact: true }).waitFor();
			assert.deepEqual(await plates.allInnerTexts(), ["All plates", "Box", "Lid", "Knob"]);
			await shot("design-plates");
			await plates.nth(2).click();
			await page.waitForURL(/plate=2/);
			await page.getByText("50 × 40 × 15 mm").waitFor();
			assert.match((await page.getByRole("link", { name: "Download STL" }).getAttribute("href"))!, /plate-2\.stl$/);
			assert.deepEqual(await small(), []);
			await shot("design-plate");
			await page.goto(`${url}/slicing?design=cable-box&v=1&plate=2`);
			await page.getByRole("region", { name: "Slice a design" }).waitFor();
			assert.equal(await page.getByRole("button", { name: "Lid", pressed: true }).count(), 1);
			await page.getByRole("button", { name: "Knob" }).click();
			await page.waitForURL(/plate=3/);
			await shot("prepare-plate");
			const [asked] = await Promise.all([
				page.waitForRequest((request) => request.url().endsWith("/api/queue/prepare")),
				page.getByRole("button", { name: "Slice", exact: true }).click(),
			]);
			assert.partialDeepStrictEqual(asked.postDataJSON(), { design: "cable-box", version: 1, plate: 3 });
		});

		it("shares a design as a link that opens with its dimensions", async () => {
			await start("/designs/headphone-hook");
			await page.evaluate(() =>
				Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void ((window as any).copied = text) } }),
			);
			await page.getByRole("button", { name: "Design actions" }).click();
			await page.getByRole("button", { name: "Share", exact: true }).click();
			await page.getByRole("button", { name: "Copy link" }).click();
			await page.getByText("Copied").waitFor();
			await shot("share");
			const link = await page.evaluate(() => (window as any).copied as string);
			assert.ok(link.startsWith(`${url}/open#`));
			await page.goto("about:blank");
			await page.goto(link);
			await heading("Headphone hook");
			await model();
			assert.equal(await page.getByLabel("span", { exact: true }).inputValue(), "30");
			await page.goto("about:blank");
			await page.goto(link.slice(0, -40));
			await page.getByText("This link is incomplete").waitFor();
		});

		it("shops for every project by project and store, and copies the list by store", async () => {
			await page.addInitScript(() =>
				Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void ((window as any).copied = text) } }),
			);
			const rows = () => page.locator(".shopping-list .project-text strong").allInnerTexts();
			const stores = () => page.getByRole("navigation", { name: "Stores" }).getByRole("link").allTextContents();
			const copied = async () => {
				await page.getByRole("button", { name: "Copy list" }).click();
				await page.getByText("Shopping list copied.").waitFor();
				return page.evaluate(() => (window as any).copied as string);
			};
			await start("/projects");
			await page.getByRole("link", { name: "Shopping list" }).click();
			await page.waitForURL(/\/projects\?view=shopping$/);
			assert.deepEqual(await stores(), ["All stores", "Amazon 3", "AliExpress 2", "Botland 2", "No link 1"]);
			assert.equal((await rows()).length, 6);
			await shot("shopping-all");

			await page.getByRole("link", { name: /^Amazon/ }).click();
			await page.waitForURL(/view=shopping&store=amazon$/);
			assert.deepEqual(await rows(), ["1 × ESP32-C3 board", "1 × LED strip", "1 × Raspberry Pi Pico W"]);
			await shot("shopping-store");
			assert.equal(
				await copied(),
				[
					"Amazon",
					"1 × ESP32-C3 board · €4 each · Desk lamp · https://www.amazon.de/dp/B0B1",
					"1 × LED strip · Warm white, 1 m · Desk lamp · https://www.amazon.co.uk/dp/B0C2",
					"1 × Raspberry Pi Pico W · Plant monitor · https://amzn.eu/d/abc",
				].join("\n"),
			);

			const project = page.getByRole("combobox", { name: "Project" });
			await project.selectOption({ label: "Plant monitor" });
			await page.waitForURL(/view=shopping&project=plant&store=amazon$/);
			assert.deepEqual(await rows(), ["1 × Raspberry Pi Pico W"]);
			await shot("shopping-both");

			await page.getByRole("link", { name: "All stores" }).click();
			await page.waitForURL(/view=shopping&project=plant$/);
			assert.deepEqual(await rows(), ["2 × Soil moisture sensor", "1 × 18650 cell", "1 × Raspberry Pi Pico W"]);
			await shot("shopping-project");
			assert.equal(
				await copied(),
				[
					"Botland",
					"2 × Soil moisture sensor · https://botland.com.pl/czujniki/1234.html",
					"1 × Raspberry Pi Pico W · https://botland.com.pl/raspberry-pi/5678.html",
					"",
					"Amazon",
					"1 × Raspberry Pi Pico W · https://amzn.eu/d/abc",
					"",
					"No link",
					"1 × 18650 cell",
				].join("\n"),
			);

			await page.goto(url + "/projects?view=shopping&project=lamp&store=botland");
			await page.getByText("Nothing to buy from Botland for Desk lamp.").waitFor();
			assert.deepEqual(await rows(), []);
			await shot("shopping-empty");
			await page.getByRole("link", { name: "Clear filters" }).click();
			await page.waitForURL(/\/projects\?view=shopping$/);
			assert.equal((await rows()).length, 6);

			// A project's own page has what it needs under Buy, and a part that arrived stays there, ticked.
			await page.goto(url + "/projects/lamp");
			const bought = () => page.locator('.project-buy .part-state[aria-pressed="true"]').count();
			await page.getByRole("heading", { name: "Buy" }).waitFor();
			assert.deepEqual(await page.locator(".project-buy .project-text strong").allInnerTexts(), [
				"1 × ESP32-C3 board",
				"1 × LED strip",
				"12 × M3 heat-set inserts",
				"1 × USB-C cable",
			]);
			assert.equal(await bought(), 1);
			await page.getByRole("button", { name: "Owned · ESP32-C3 board" }).click();
			await page.waitForFunction(() => document.querySelectorAll('.project-buy .part-state[aria-pressed="true"]').length === 2);
			assert.equal(await posts("projects"), 1);
			assert.equal(
				await copied(),
				[
					"AliExpress",
					"12 × M3 heat-set inserts · https://aliexpress.com/item/1005005.html",
					"",
					"Amazon",
					"1 × LED strip · Warm white, 1 m · https://www.amazon.co.uk/dp/B0C2",
				].join("\n"),
			);
		});

		it("shows a project's build first, keeps what is known to one closed line each, and starts chats that belong to it", async () => {
			await start("/projects/lamp");
			// The first design shows live. One kept at a version says so, and a printed one says that.
			await page.getByRole("img", { name: "Cable box" }).and(page.locator("[data-triangles]")).waitFor();
			assert.deepEqual(await page.locator(".project-piece .project-line-text").allInnerTexts(), [
				"Cable box\nShown above · v1 · 3 plates",
				"Headphone hook\nKept at v2 · 62 × 40 × 44 mm",
				"Cable clip\nv1 · 18 × 12 × 9 mm",
			]);
			// Only the clip was printed, and nobody said yet whether it worked.
			assert.deepEqual(await page.locator(".project-piece").nth(2).locator(".status-text").allInnerTexts(), ["Printed"]);
			assert.equal(await page.locator(".project-piece .status-text").count(), 1);
			assert.equal(await page.getByRole("link", { name: /Assembly instructions/ }).getAttribute("href"), "/designs/cable-box/instructions/" + "c".repeat(32));
			const line = (name: string) => page.getByRole("button", { name, exact: true });
			for (const name of ["Warnings (2)", "Notes (2)", "Chats (1)"]) assert.equal(await line(name).getAttribute("aria-expanded"), "false", name);
			assert.equal(await page.getByText("The strip is 10 mm wide.").count(), 0);
			assert.deepEqual(await small(), []);
			await shot("project");

			// Warnings: the version that is kept behind, and the bought part that has no room in the print.
			await line("Warnings (2)").click();
			await page.getByText("Headphone hook is kept at v2. The main version is v3.").waitFor();
			await page.getByText("Runs into the print.").waitFor();
			await page.getByRole("img", { name: "Assembly" }).waitFor();
			await line("Warnings (2)").click();
			assert.equal(await page.getByRole("img", { name: "Assembly" }).count(), 0);

			// A note says where it comes from, and one the person rewrote is theirs.
			await line("Notes (2)").click();
			assert.deepEqual(await page.locator(".project-notes li > div").allInnerTexts(), [
				"The strip is 10 mm wide.\n\nYou said",
				"The box grew to 130 mm for the board.\n\nCable box v1",
			]);
			await shot("project-notes");
			await page.getByRole("button", { name: "Edit note 2" }).click();
			const dialog = page.getByRole("dialog", { name: "Edit note" });
			await dialog.getByLabel("Note").fill("The box is 130 mm long, for the board.");
			await dialog.getByRole("button", { name: "Save" }).click();
			await page.getByText("The box is 130 mm long, for the board.").waitFor();
			assert.equal(await page.locator(".project-notes li > div").nth(1).innerText(), "The box is 130 mm long, for the board.\n\nYou wrote");
			await page.getByRole("button", { name: "Edit note 1" }).click();
			await dialog.getByRole("button", { name: "Remove" }).click();
			await dialog.getByRole("button", { name: "Remove" }).click();
			await line("Notes (1)").waitFor();

			// A chat started here names the project in its header, and is one of the project's chats from its first message.
			await page.getByRole("link", { name: "Chat about this project" }).click();
			await page.waitForURL(/\/projects\/lamp\/chat$/);
			const home = page.locator(".chat .bar").getByRole("link", { name: "Desk lamp" });
			await home.waitFor();
			await page.getByLabel("Message", { exact: true }).fill("Make the lid taller");
			await page.getByRole("button", { name: "Send" }).click();
			await page.waitForURL(/\/chats\/\d+$/);
			await home.waitFor();
			await shot("project-chat");
			await home.click();
			await page.waitForURL(/\/projects\/lamp$/);
			await line("Chats (2)").click();
			assert.deepEqual(await page.locator(".project-chats a").allInnerTexts(), ["What is the printer doing?", "Make the lid taller"]);
			// A chat outside the project names none.
			await page.goto(url + "/chats/7");
			await page.locator(".log").waitFor();
			assert.equal(await page.locator(".chat .bar .crumbs").count(), 0);
		});

		it("tells builds from one-offs, and finds projects, designs and parts", async () => {
			await start("/projects");
			const lines = async () => (await page.locator(".project-index li").allInnerTexts()).map((line) => line.split(/\n+/));
			await page.locator(".project-index li").first().waitFor();
			assert.deepEqual(await lines(), [
				["Desk lamp", "3 designs", "3 to buy"],
				["Plant monitor", "Nothing designed yet", "3 to buy"],
				["Drawer dividers", "Nothing designed yet"],
				["Drill guide", "v1"],
				// Two that have no project yet are never left out.
				["Spool dryer foot with a rather long name", "v2"],
				["Shelf bracket", "v4"],
			]);
			assert.deepEqual(
				await page.locator(".project-stack").evaluateAll((stacks) => stacks.map((stack) => stack.querySelectorAll(".picture").length)),
				[3, 0, 0, 1, 1, 1],
			);
			await shot("projects");

			const search = page.getByRole("textbox", { name: "Search" });
			await search.pressSequentially("bóx");
			await page.getByText("Design in Desk lamp · v1").waitFor();
			assert.equal(await search.inputValue(), "bóx");
			// The box, and the brief and the parts of others have no such word.
			assert.deepEqual(await lines(), [["Cable box", "Design in Desk lamp · v1"]]);
			await page.locator(".project-index a").click();
			await page.waitForURL("**/designs/cable-box");
			await page.goBack();
			await page.waitForURL(/[?&]q=/);
			assert.equal(await search.inputValue(), "bóx");

			await search.fill("cable");
			await page.getByText("1 × USB-C cable").waitFor();
			await shot("projects-search");
			assert.deepEqual(await lines(), [
				["Desk lamp", "Project · 3 designs", "3 to buy"],
				["Cable box", "Design in Desk lamp · v1"],
				["Cable clip", "Design in Desk lamp · v1"],
				["1 × USB-C cable", "Owned for Desk lamp"],
			]);
			await search.fill("zebra");
			await page.getByText("Nothing here is called “zebra”.").waitFor();
			await page.getByRole("button", { name: "Clear the search" }).click();
			await page.getByRole("link", { name: "Shopping list" }).waitFor();
			await page.waitForURL(url + "/projects");

			// A one-off opens on its design, and its own page is one step up.
			await page.getByRole("link", { name: /Drill guide/ }).click();
			await page.waitForURL("**/designs/drill-guide");
			const crumbs = page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link");
			await crumbs.nth(1).waitFor();
			assert.deepEqual(await crumbs.allTextContents(), ["Projects", "Drill guide"]);
			await shot("one-off");
			await crumbs.nth(1).click();
			await page.waitForURL("**/projects/guide");
			await page.getByRole("button", { name: "Add", exact: true }).waitFor();
		});

		it("lists what only this browser has under the projects, and opens a file from there", async () => {
			await start("/projects");
			await page.getByRole("link", { name: /Drill guide/ }).waitFor();
			// As saved here, in the shape the browser keeps.
			await page.evaluate(async () => {
				const source = await (await fetch("/api/designs/headphone-hook/3/model.json")).json();
				const stl = new Uint8Array(await (await fetch("/api/designs/hh/v3/model.stl")).arrayBuffer());
				const opened = indexedDB.open(document.documentElement.dataset.workspace ? "brozzle-" + document.documentElement.dataset.workspace : "brozzle", 1);
				await new Promise((resolve) => (opened.onsuccess = resolve));
				const transaction = opened.result.transaction("designs", "readwrite");
				const version = { number: 1, note: "", createdAt: "2026-12-01T10:00:00.000Z", size: [30, 20, 4], source, stl, picture: null };
				transaction.objectStore("designs").put({ id: "local-1", name: "Cable comb", kind: "one-off", current: 1, tip: 1, versions: [version] });
				await new Promise((resolve) => (transaction.oncomplete = resolve));
			});
			await page.reload();
			await page.getByRole("heading", { name: "Saved in this browser" }).waitFor();
			await page.getByRole("link", { name: /Cable comb/ }).scrollIntoViewIfNeeded();
			await shot("projects-local");
			assert.deepEqual(await small(), []);
			await page.getByRole("textbox", { name: "Search" }).fill("comb");
			await page.getByRole("link", { name: /Cable comb/ }).click();
			await page.waitForURL("**/designs/local-1");
			await page.getByRole("heading", { level: 1, name: "Cable comb" }).waitFor();
			// The studio doesn't have it, so a message takes the model along.
			await page.goto(`${url}/chats/5`);
			await page.getByRole("button", { name: "Add", exact: true }).click();
			await page.getByRole("button", { name: /^Designs/ }).click();
			await page.getByRole("button", { name: /^Cable comb/ }).click();
			await page.getByRole("button", { name: "Add to message" }).click();
			await page.locator(".attachments").getByText("Cable comb v1.stl").waitFor();
			await page.goto(`${url}/designs/local-1`);
			await model("12");
			assert.deepEqual(await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link").allTextContents(), ["Projects"]);
			// Deleting it ends on the projects, which no longer have it.
			await page.getByRole("button", { name: "Design actions" }).click();
			await page.getByRole("button", { name: "Delete" }).click();
			await page.locator(".popup").getByRole("button", { name: "Delete" }).click();
			await page.waitForURL(url + "/projects");
			await page.getByRole("link", { name: /Drill guide/ }).waitFor();
			await page.getByText("Cable comb").waitFor({ state: "detached" });

			await page.getByRole("button", { name: "New", exact: true }).click();
			await shot("projects-new");
			await page.getByRole("link", { name: "Open a design file" }).click();
			await heading("Open a design");
			await page.goBack();
			await page.getByRole("button", { name: "New", exact: true }).click();
			await page.getByRole("button", { name: "Describe a design in chat" }).click();
			await page.waitForURL(url + "/");
			await page.waitForFunction(() => [...document.querySelectorAll("textarea")].some(({ value }) => value === "Design "));
		});

		it("moves a design to another project, and copies one from another project into this one", async () => {
			await start("/designs/cable-box");
			await page.getByRole("button", { name: "Design actions" }).click();
			await page.getByRole("button", { name: "Move to a project" }).click();
			const move = page.getByRole("dialog", { name: "Move Cable box" });
			// Not where it is already. The board is placed in the box, the other parts are not.
			assert.deepEqual(await move.getByRole("option").allInnerTexts(), ["Plant monitor", "Drawer dividers", "Drill guide", "New project"]);
			await move.getByText("It leaves Desk lamp and takes 1 × ESP32-C3 board along.").waitFor();
			await shot("design-move");
			await move.getByRole("button", { name: "Move", exact: true }).click();
			await page.waitForURL(/\/projects\/plant$/);
			await page.locator(".project-piece").getByText("Cable box").waitFor();

			await page.getByRole("button", { name: "Add", exact: true }).click();
			await page.getByRole("button", { name: "Design", exact: true }).click();
			const add = page.getByRole("dialog", { name: "Add design" });
			// What is here already isn't offered, and what is in another project comes last.
			const offered = (await add.getByRole("option").allInnerTexts()).filter((name) => !/No test/.test(name));
			assert.ok(!offered.some((name) => name.startsWith("Cable box")));
			assert.deepEqual(offered.slice(-3), ["Drill guide", "Headphone hook · in Desk lamp", "Cable clip · in Desk lamp"]);
			await add.getByRole("combobox", { name: "Design" }).selectOption({ label: "Cable clip · in Desk lamp" });
			await add.getByText("The copy has every version. Later changes to one don’t reach the other.").waitFor();
			await shot("project-copy");
			await add.getByRole("button", { name: "Move", exact: true }).click();
			await add.getByText("It leaves Desk lamp.").waitFor();
			await add.getByRole("button", { name: "Copy", exact: true }).click();
			await add.getByRole("button", { name: "Make copy" }).click();
			await add.waitFor({ state: "hidden" });
			await page.locator(".project-piece").getByText("Cable clip").waitFor();
			await page.goto(url + "/projects/lamp");
			await page.locator(".project-piece").getByText("Cable clip").waitFor();
			assert.equal(await page.locator(".project-piece").getByText("Cable box").count(), 0);
		});

		it("takes a one-off into a project, lets a design out again, and deletes a project with its designs", async () => {
			await start("/projects/lamp");
			await page.getByRole("button", { name: "Add", exact: true }).click();
			await page.getByRole("button", { name: "Design", exact: true }).click();
			const add = page.getByRole("dialog", { name: "Add design" });
			await add.getByRole("combobox", { name: "Design" }).selectOption({ label: "Drill guide" });
			// It has no reason to stay behind.
			assert.equal(await add.getByText(/It leaves/).count(), 0);
			await add.locator("footer").getByRole("button", { name: "Move", exact: true }).click();
			await add.waitFor({ state: "hidden" });
			await page.locator(".project-piece").getByText("Drill guide").waitFor();

			await page.getByRole("button", { name: "Edit Cable box in this project" }).click();
			const edit = page.getByRole("dialog", { name: "Edit design" });
			await edit.getByRole("button", { name: "Remove" }).click();
			const out = page.getByRole("dialog", { name: "Take Cable box out?" });
			await out.getByText("It gets a project of its own. It leaves Desk lamp and takes 1 × ESP32-C3 board along.").waitFor();
			await shot("project-take-out");
			await out.getByRole("button", { name: "Take out" }).click();
			await out.waitFor({ state: "hidden" });
			await page.locator(".project-piece").getByText("Cable box").waitFor({ state: "detached" });

			await page.getByRole("button", { name: "Project actions" }).click();
			await page.getByRole("button", { name: "Delete" }).click();
			const remove = page.getByRole("dialog", { name: "Delete Desk lamp?" });
			await remove
				.getByText(
					/^This deletes its 3 designs, with \d+ versions\. Links to them stop working\. Its chats stay\. You can restore it for 30 days from Recently deleted, below your projects\.$/,
				)
				.waitFor();
			await shot("project-delete");
			await remove.getByRole("button", { name: "Delete project" }).click();
			await page.waitForURL(/\/projects$/);
			await page.getByRole("link", { name: /Cable box/ }).waitFor();
			await page.getByRole("link", { name: "Desk lamp" }).waitFor({ state: "detached" });

			const deleted = page.getByRole("link", { name: "Recently deleted" });
			await deleted.scrollIntoViewIfNeeded();
			await shot("projects-deleted-link");
			await deleted.click();
			await heading("Recently deleted");
			await page.getByText("Project · 3 designs · 30 days left").waitFor();
			await page.getByText("Project · 2 designs · 6 days left").waitFor();
			await shot("projects-deleted");
			await page.getByRole("button", { name: "Restore Desk lamp" }).click();
			await page.getByText("Desk lamp is back.").waitFor();
			assert.equal(await page.getByRole("button", { name: "Restore Desk lamp" }).count(), 0);
			await shot("projects-restored");
			await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Projects" }).click();
			await page.getByRole("link", { name: /Desk lamp/ }).click();
			await page.locator(".project-piece").getByText("Drill guide").waitFor();
		});

		it("checks the printed walls before offering a local G-code download", { skip: without("slicer") }, async () => {
			await page.route("**/api/designs", async (route) => {
				const response = await route.fetch();
				const designs = (await response.json()) as Design[];
				const hook = designs.find(({ id }) => id === "headphone-hook")!;
				for (const version of hook.versions) {
					const lines = version.number === 2 ? 3 : 2;
					const wall = { name: "Hook root", kind: "walls" as const, along: "x" as const, at: [3, 0, 1], size: [10, 1.3, 2], lines };
					version.verification = { engine: "SolidCraft", checks: [], targets: { toolpaths: [wall] } };
				}
				await route.fulfill({ response, json: designs });
			});
			const download = page.getByRole("link", { name: "G-code", exact: true });
			for (const v of [2, 3]) {
				await start("/designs/headphone-hook?v=" + v);
				await page.getByRole("link", { name: "Slice", exact: true }).click();
				await page.getByRole("combobox", { name: "Printer", exact: true }).selectOption("0");
				await page.getByRole("region", { name: "Slice a design" }).getByRole("button", { name: "Slice", exact: true }).click();
				await page.waitForURL(/job=/);
				if (v === 2) {
					const alert = page.getByRole("alert");
					await alert.waitFor({ timeout: 60_000 });
					assert.match(await alert.innerText(), /Hook root.*2 continuous wall lines.*3/);
					assert.equal(await download.count(), 0);
					await shot("toolpath-issue");
				} else {
					await download.waitFor({ timeout: 60_000 });
					await shot("toolpath-checked");
				}
			}
		});

		it("slices in the browser while another tab is shown", { skip: without("slicer") }, async () => {
			await start("/designs/headphone-hook?v=2");
			await page.getByRole("link", { name: "Slice", exact: true }).click();
			await page.getByRole("combobox", { name: "Printer", exact: true }).selectOption("0");
			await page.getByRole("button", { name: "Prototype" }).click();
			await page.getByRole("button", { name: "PETG" }).click();
			await shot("slice-form");
			assert.deepEqual(await small(), []);
			await page.getByRole("region", { name: "Slice a design" }).getByRole("button", { name: "Slice", exact: true }).click();
			await page.waitForURL(/job=/);
			const job = page.url();
			await visit("Projects");
			await heading("Projects");
			await page.goBack();
			await page.waitForURL(job);
			await page.getByRole("button", { name: "Layers", exact: true }).click({ timeout: 60_000 });
			await page.getByText(/Layer \d+ of \d+/).waitFor();
			await page.getByText("AGPL-3.0-only").waitFor();
			await shot("sliced-here");
			await page.getByRole("link", { name: "Slice for printer" }).click();
			const printer = page.getByRole("combobox", { name: "Printer", exact: true });
			assert.equal(await printer.inputValue(), "1");
			assert.equal(await page.getByRole("combobox", { name: "Design", exact: true }).locator("option:checked").innerText(), "Headphone hook v2");
		});

		it("edits a design in SolidCraft and saves it", { skip: without("solidcraft") }, async () => {
			page.setDefaultTimeout(60_000);
			await start("/designs/headphone-hook/editor?v=3");
			await page.getByRole("button", { name: "Save" }).and(page.locator(":enabled")).waitFor();
			const name = await page.evaluate(async () => {
				const app = (document.querySelector("iframe")!.contentWindow as any).solidcraft;
				await app.execute("parameters.change", { name: "span", expression: "44 mm" });
				return (await app.request("document.export")).name as string;
			});
			assert.equal(name, "Headphone hook");
			await page.waitForTimeout(2500);
			await shot("solidcraft");
			await visit("Printing");
			await page.waitForURL("**/prints");
			await page.goBack();
			await page.getByRole("button", { name: "Save" }).and(page.locator(":enabled")).click();
			await page.locator(".popup").getByRole("button", { name: "Save" }).click();
			await page.waitForURL("**/designs/headphone-hook?v=4");
			const source = (await (await fetch(`${url}/api/designs/headphone-hook/4/model.json`)).json()) as { params: { name: string; expr: string }[] };
			assert.equal(source.params.find(({ name }) => name === "span")?.expr, "44 mm");
		});

		it("works without a studio: opens every format, adjusts, saves and slices", { skip: without("cad") || without("slicer") }, async () => {
			page.setDefaultTimeout(60_000);
			await start("/", "alone");
			await heading("Open a design");
			await shot("alone");
			// Without a studio there is no menu or sidebar to go anywhere else.
			assert.equal(await page.locator(".menu-button, nav[aria-label=Views]").count(), 0);
			for (const format of ["plate.json", "block.sc", "block.step", "block.stl", "block.3mf"]) {
				const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Choose a file" }).click()]);
				await chooser.setFiles(join(FIXTURES, format));
				await page.locator(".model-view canvas[data-triangles]").waitFor();
				await page.getByRole("button", { name: "Save" }).and(page.locator(":enabled")).waitFor();
				if (format !== "plate.json") {
					await page.goto(`${url}/open`);
					continue;
				}
				await page.getByRole("button", { name: "More span" }).click();
				await page.getByRole("button", { name: "Save" }).and(page.locator(":enabled")).click();
				await page.getByLabel("Name").fill("Wall plate");
				await page.locator(".popup").getByRole("button", { name: "Save" }).click();
				await page.waitForURL(/designs\/local-.*v=1/);
				await page.getByRole("heading", { name: "Wall plate" }).waitFor();
				await page.locator(".stage canvas[data-triangles]").waitFor();
				await shot("alone-saved");
				await page.reload();
				await page.getByText("31 ×").waitFor();
				// Saved designs are found again without their link, also by somebody who came to open a studio.
				await page.goto(`${url}/chat`);
				await page.getByRole("link", { name: "Designs in this browser" }).click();
				await heading("Designs");
				await page.getByText("Only this browser has these").waitFor();
				await shot("alone-designs");
				assert.deepEqual(await small(), []);
				await page.locator(".gallery").getByRole("link", { name: "Wall plate" }).click();
				await page.getByText("31 ×").waitFor();
				await page.getByRole("link", { name: "Slice", exact: true }).click();
				await page.getByRole("region", { name: "Slice a design" }).getByRole("button", { name: "Slice", exact: true }).click();
				await page.getByText("AGPL-3.0-only").waitFor();
				assert.equal(await page.getByRole("link", { name: "Connect a printer" }).count(), 0);
				assert.equal(await page.getByRole("button", { name: "Add to queue" }).count(), 0);
				await page.locator(".bar").getByRole("link", { name: "New print" }).click();
				await page.locator(".bar").getByRole("link", { name: "Wall plate", exact: true }).click();
				await page.getByRole("heading", { name: "Wall plate" }).waitFor();
				await page.getByRole("button", { name: "Design actions" }).click();
				await page.getByRole("button", { name: "Delete" }).click();
				await page.locator(".popup").getByRole("button", { name: "Delete" }).click();
				await heading("Designs");
				await page.getByText("Clean plate so far.").waitFor();
				await page.goto(`${url}/open`);
			}
		});
	});
}

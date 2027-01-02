// Drives the built app in a real browser, on a phone and on a desktop. Screenshots go to web/screenshots.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { type Browser, type BrowserContext, type Locator, type Page } from "playwright";
import { FILES } from "../../src/nano/files.ts";
import type { Project } from "../../../src/api.ts";
import { close, open } from "./fake-server.ts";
import { isWebkit, launch, launchProfile, openMenu, reportPicker } from "./launch.ts";

const SHOTS = join(import.meta.dirname, "../../screenshots");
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

it("serves the same built app with and without Brotli", async () => {
	const html = await (await fetch(url)).text();
	const script = /<script type="module"[^>]*src="([^"]+)"/.exec(html)![1];
	const load = (encoding: string) => fetch(url + script, { headers: { "accept-encoding": encoding } });
	const plain = await load("br;q=0, identity");
	const compressed = await load("gzip, br");
	assert.equal(plain.headers.get("content-encoding"), null);
	assert.equal(compressed.headers.get("content-encoding"), "br");
	for (const response of [plain, compressed]) {
		assert.equal(response.headers.get("vary"), "Accept-Encoding");
		assert.equal(response.headers.get("content-type"), "text/javascript");
	}
	assert.equal(await compressed.text(), await plain.text());
});

/** Every page, empty and alone, and what opens on them, as `path|button|button`. */
const RULED = [
	"/",
	"/chats/7",
	"/chats/7/draft",
	"/chats/99",
	"/projects",
	"/projects?view=shopping",
	"/projects?q=box",
	"/projects|Actions for Drill guide",
	"/projects|Actions for Drill guide|Delete",
	"/projects?q=nothing",
	"/designs/drill-guide",
	"/projects/lamp",
	"/projects/lamp?view=assembly",
	"/projects/lamp/chat",
	"/projects/gone",
	"/designs/headphone-hook",
	"/designs/headphone-hook/adjust",
	"/designs/headphone-hook/editor?v=3",
	"/designs/cable-box/instructions/cccccccccccccccccccccccccccccccc?step=2",
	"/designs/cable-box/instructions/cccccccccccccccccccccccccccccccc?step=5",
	"/designs/cable-box/instructions/0",
	"/designs/gone",
	"/remix",
	"/open",
	"/slicing",
	"/slicing?job=c3",
	"/prints",
	"/prints/jobs/41",
	"/prints/jobs/gone",
	"/prints/history/gone",
	"/agents",
	"/agents?workspace|Default",
	"/printer",
	"/printer|Remove Acme Silk @BBL X1",
	"/nope",
	"empty:/projects",
	"empty:/prints",
	"empty:/slicing",
	"alone:/open",
	"alone:/designs",
	"/prints|Menu",
	"/chats/7|Chat actions",
	"/chats/5|Chat actions|Rename",
	"/chats/5|Chat actions|Move to project",
	"/chats/5|Chat actions|Delete",
	"/chats/7|Add",
	"/|Model: GPT-6.3 Astra, effort Medium. Change it for this chat",
	"/chats/5|Add|Designs Draw on one or add it",
	"/designs/headphone-hook|Design version v3",
	"/designs/headphone-hook?v=2",
	"/designs/headphone-hook|Design actions",
	"/designs/headphone-hook|Design actions|Delete",
	"/designs/headphone-hook|Design actions|Share",
	"/designs/headphone-hook|Design actions|Move to a project",
	"/designs/headphone-hook|Design actions|Copy to a project",
	"/projects?view=deleted",
	"empty:/projects?view=deleted",
	"/projects|New",
	"/projects|New|Empty project",
	"/projects/lamp|Project actions",
	"/projects/lamp|Project actions|Delete",
	"/projects/lamp|Edit ESP32-C3 board",
	"/projects/plant|Sizes of Raspberry Pi Pico W",
	"/projects/lamp|Add",
	"/projects/lamp|Add|Note",
	"/projects/lamp|Add|Design",
	"/projects/lamp|Edit Cable box in this project",
	"offer:/chats/5",
	"race:/chats/5",
];
const fake = async <T = unknown>(path: string): Promise<T> => (await fetch(`${url}/fake/${path}`)).json() as Promise<T>;
const log = () => fake<string[]>("log");

for (const [label, viewport, mobile] of [
	["phone", { width: 390, height: 844 }, true],
	["desktop", { width: 1440, height: 900 }, false],
] as const) {
	describe(label, () => {
		let page: Page;
		let box: Locator;
		let send: Locator;
		let crashes: string[];

		const options = {
			viewport,
			// Far from the server's zone, so that a time read on the wrong clock shows.
			timezoneId: "Pacific/Kiritimati",
			hasTouch: mobile,
			isMobile: mobile,
			deviceScaleFactor: mobile ? 2 : 1,
			acceptDownloads: true,
		};
		const openPage = async (context: BrowserContext) => {
			page = await context.newPage();
			await reportPicker(page);
			page.setDefaultTimeout(5000);
			crashes = [];
			page.on("pageerror", ({ message }) => crashes.push(message));
			box = page.getByLabel("Message", { exact: true });
			send = page.locator(".send");
		};
		beforeEach(async () => openPage(await browser.newContext(options)));
		afterEach(async () => {
			await page.context().close();
			assert.deepEqual(crashes, []);
		});

		async function start(path = "/chats/7", reset = "reset") {
			await fake(reset);
			await page.goto(url + path);
			await page.waitForTimeout(400);
		}
		async function shot(name: string) {
			const overflow = await page.evaluate(() => (document.querySelector(".chat") ? document.documentElement.scrollHeight - innerHeight : 0));
			assert.ok(overflow <= 0, `the page scrolls by ${overflow}`);
			await page.screenshot({ path: join(SHOTS, `${label}-${name}.png`) });
		}
		/** For tests of the page around SolidCraft. Leaving while its 249 MB start fails the download, and holds WebKit on Linux up for 20 seconds. */
		const withoutSolidCraft = () => page.route("**/engines/solidcraft/**", (route) => route.fulfill({ contentType: "text/html", body: "" }));
		const arrow = () => page.locator(".bar .back");
		const top = () => page.locator(".log").evaluate((log) => Math.round(log.scrollTop));
		/** Scrolls the chat as a finger does. */
		const scrollTo = async (top: number) => {
			await page.locator(".log").evaluate((log, top) => {
				log.dispatchEvent(new Event("touchmove"));
				log.scrollTop = top;
			}, top);
			await page.waitForTimeout(300);
		};
		/** How far the chat is from its end. */
		const gap = () => page.locator(".log").evaluate((log) => Math.round(log.scrollHeight - log.scrollTop - log.clientHeight));
		const dataTransfer = (name: string) =>
			page.evaluateHandle((name) => {
				const data = new DataTransfer();
				data.items.add(new File(["x"], name));
				return data;
			}, name);

		it("shows the studio and fills the draft from a starter", async () => {
			await page.emulateMedia({ reducedMotion: "reduce" });
			await start("/", "reset?empty=1");
			await page.locator(".specimen").waitFor();
			await page.evaluate(() => document.fonts.ready);
			assert.ok(await page.locator(".log").evaluate((log) => log.scrollWidth <= log.clientWidth));
			const greeting = page.locator(".lettering img");
			await greeting.evaluate((img: HTMLImageElement) => img.decode());
			const word = await greeting.getAttribute("alt");
			assert.match(word ?? "", /^(cookin|brewin|buildin|whippin)’( up)?\?$/);
			await shot("welcome");
			await page.getByRole("button", { name: "Slice this file for PLA" }).click();
			assert.equal(await box.inputValue(), "Slice this file for PLA");
			await box.fill("A different draft");
			assert.equal(await greeting.getAttribute("alt"), word);
		});

		it("offers the speech model once, and downloads it while the person goes elsewhere", async () => {
			await page.context().close();
			await openPage(await launchProfile(options));
			// The test browser has no graphics device that can run it. This studio never answers, so a reload cuts the download off.
			await page.addInitScript(() =>
				Object.defineProperty(navigator, "gpu", { value: { requestAdapter: async () => ({ features: new Set(["shader-f16"]) }) }, configurable: true }),
			);
			// It would load the downloaded model.
			await page.route("**/nano.worker-*.js", (route) => route.fulfill({ contentType: "text/javascript", body: "postMessage({ ready: true })" }));
			const model = "**/api/dictation/model/*";
			await page.route(model, () => {});
			const offer = page.getByRole("region", { name: "Faster dictation" });
			const button = (name: string) => page.getByRole("button", { name, exact: true });
			// A print waits for an answer here.
			await start();
			assert.equal(await offer.isVisible(), false);
			await start("/?workspace");
			await offer.getByRole("button", { name: "Nah" }).waitFor();
			await shot("speech-offer");
			await box.fill("A hook");
			await offer.waitFor({ state: "hidden" });
			await box.fill("");
			await offer.getByRole("button", { name: "Nah" }).click();
			await offer.waitFor({ state: "hidden" });
			await page.reload();
			await box.waitFor();
			await page.waitForTimeout(500);
			assert.equal(await offer.isVisible(), false);

			await page.goto(url + "/devices?workspace");
			await button("Download speech model").click();
			await page.getByText("Downloading… 0%").waitFor();
			// The app's own link, as a reload would start over.
			if (mobile) await openMenu(page);
			await page.getByRole("link", { name: "New chat" }).first().click();
			await offer.getByText("0 of 272 MB. Keep Brozzle open.").waitFor();
			await shot("speech-downloading");
			await page.reload();
			await offer.getByText("0 of 272 MB. Keep Brozzle open.").waitFor();
			await offer.getByRole("button", { name: "Stop" }).click();
			await offer.waitFor({ state: "hidden" });
			await page.goto(url + "/devices?workspace");
			await button("Download speech model").waitFor();

			// Losing the connection leaves the choice open, and the message box as it was once the person types.
			await page.evaluate(() => localStorage.removeItem("brozzle-speech-choice"));
			await page.goto(url + "/?workspace");
			await page.unroute(model);
			await page.route(model, (route) => route.abort());
			await offer.getByRole("button", { name: "Go on then" }).click();
			await offer.getByText("Stopped at 0 of 272 MB.").waitFor();
			await shot("speech-failed");
			await box.fill("A hook");
			await offer.waitFor({ state: "hidden" });
			await box.fill("");
			// With every file here, it says so for a moment and doesn't ask again.
			await page.evaluate(async (names) => {
				const cache = await caches.open("brozzle-speech-1");
				await Promise.all(names.map((name) => cache.put(`/api/dictation/model/${name}`, new Response("x"))));
			}, Object.keys(FILES));
			await offer.getByRole("button", { name: "Pick it up" }).click();
			await offer.getByText("All ears.").waitFor();
			await shot("speech-done");
			await offer.waitFor({ state: "hidden" });
			await page.reload();
			await box.waitFor();
			await page.waitForTimeout(500);
			assert.equal(await offer.isVisible(), false);
		});

		it("gives a message that needs a second line the width of the box", async () => {
			await start();
			const layout = () =>
				page.locator(".prompt").evaluate((prompt) => {
					const [text, send] = [".grow", ".send"].map((part) => prompt.querySelector(part)!.getBoundingClientRect());
					return { fills: text.width > prompt.clientWidth - 30, sendBelow: send.top >= text.bottom };
				});
			const oneRow = { fills: false, sendBelow: false };
			const stacked = { fills: true, sendBelow: true };
			await box.click();
			await page.keyboard.type("A phone stand");
			assert.deepEqual(await layout(), mobile ? stacked : oneRow);
			await page.keyboard.type(" that holds it upright on my desk, with room underneath for the charging cable and a slot for a pen");
			assert.deepEqual(await layout(), stacked);
			await shot("long-message");
			// The same field, so the cursor is still in it.
			await page.keyboard.press("ControlOrMeta+A");
			await page.keyboard.type("A phone stand");
			assert.deepEqual(await layout(), mobile ? stacked : oneRow);
		});

		it("keeps the approval separate and opens work from the studio inbox without losing a new draft", async () => {
			await fake("reset");
			await fake("pauses?waiting");
			await page.goto(url);
			const inbox = page.getByRole("region", { name: "On the bench" });
			await inbox.getByText("Paused at 62%").waitFor();
			// The print leads with its real shape, and says what it waits for.
			await inbox.locator(".poster-part[data-drawn]").waitFor();
			await inbox.getByText("Put the magnets in, then Resume").waitFor();
			// The sidebar, or the menu on a phone, says the same of a print, whoever started it.
			if (mobile) await openMenu(page);
			await page.getByRole("link", { name: "Printing 62% printed" }).waitFor();
			if (mobile) await page.keyboard.press("Escape");
			assert.equal(await page.locator(".lettering").count(), 0);
			assert.equal(await page.locator(".notice").innerText(), "Headphone hook needs your OK");
			// The chat of the print that waits is behind the bar, so the next one is the latest here.
			await inbox.getByText("Left off here").waitFor();
			await box.fill("A new part");
			await fake("busy?chat=5");
			const working = inbox.getByRole("img", { name: "On it" });
			await working.waitFor();
			assert.deepEqual(await inbox.getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href"))), [
				"/prints",
				"/chats/5",
				"/chats/3",
			]);
			await inbox.getByText("Paused at 62%").click();
			await page.getByRole("button", { name: "Resume", exact: true }).waitFor();
			await page.goBack();
			await working.click();
			await page.waitForURL("**/chats/5");
			await page.goBack();
			await inbox.waitFor();
			assert.equal(await box.inputValue(), "A new part");
			// A chat in the list says how it is with focus too, and shows its mark beside the archive button.
			if (mobile) await openMenu(page);
			for (const status of ["On it", "A print needs your OK"]) {
				const chat = page.locator(".chat-list").getByRole("link", { name: new RegExp(`${status}$`) });
				await chat.focus();
				assert.equal(await chat.getAttribute("title"), await chat.getAttribute("aria-label"));
				assert.equal(await chat.count(), 1);
				const row = chat.locator("..");
				const isMarkInView = () =>
					row.locator(".approval-signal, .chat-busy").evaluate((mark) => {
						const { left, right, top, height } = mark.getBoundingClientRect();
						return [left + 1, right - 1].every((x) => mark.contains(document.elementFromPoint(x, top + height / 2)));
					});
				await page.keyboard.press("Tab");
				const archive = row.getByRole("button", { name: /^Archive/ });
				assert.ok(await archive.evaluate((button) => button === document.activeElement), "Tab goes on to the archive button");
				assert.ok(await isMarkInView(), `${status}: in view with the archive button focused`);
				await page.keyboard.press("Shift+Tab");
				assert.ok(await chat.evaluate((link) => link === document.activeElement), "Shift+Tab goes back to the chat");
				assert.ok(await isMarkInView(), `${status}: in view with the chat focused`);
				assert.equal(await chat.evaluate((link) => getComputedStyle(link).outlineColor), "rgb(255, 210, 31)", "The outline shows on the dark sidebar");
			}
		});

		it("lists the recent chats below the poster, and continues one with a tap", async () => {
			await fake("reset");
			await fake("quiet");
			await page.goto(url);
			const bench = page.getByRole("region", { name: "On the bench" });
			await bench.locator(".poster-part[data-drawn]").waitFor();
			// The latest chat with a design has the poster. The rest are the latest first, and no design is listed.
			assert.deepEqual(await bench.getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href"))), [
				"/chats/7",
				"/chats/9",
				"/chats/5",
				"/chats/3",
			]);
			await bench.locator(".poster-lead").getByText("Design ready").waitFor();
			await bench.getByRole("link", { name: "Will PETG hold up in a hot car? Left off here" }).waitFor();
			// All of it fits above the message box.
			assert.ok(await page.locator(".log").evaluate((log) => log.scrollHeight <= log.clientHeight));
			await shot("home");
			await bench.getByRole("link", { name: "Drawer dividers for the workshop" }).click();
			await page.waitForURL("**/chats/5");
			await page.getByText("slid right in with 0.35 mm").waitFor();
		});

		it("walks through assembly instructions with the parts moving in", async () => {
			await start("/designs/cable-box");
			await page.getByRole("link", { name: /Cable box.*4 steps/ }).click();
			const canvas = page.locator(".assembly-guide canvas");
			const current = page.locator(".assembly-guide-step[aria-current]");
			await canvas.and(page.locator("[data-step='4']")).waitFor();
			// The cover says what it takes: the printed parts and how they stand, then what is bought, and the tools.
			const needs = current.locator(".assembly-needs li");
			assert.deepEqual(await needs.locator("strong").allInnerTexts(), ["3 printed parts", "ESP32-C3 board", "2 × M3 screw", "Screwdriver"]);
			assert.deepEqual(await needs.first().locator(".meta, .assembly-guide-part").allInnerTexts(), ["Not printed", "Box", "Lid", "Knob"]);
			// Only a part of the project the design is in can be ticked, and the tick is the project's.
			assert.equal(await needs.getByRole("button").count(), 1);
			const board = needs.getByRole("button", { name: "Owned · ESP32-C3 board" });
			assert.equal(await board.getAttribute("aria-pressed"), "false");
			await needs.nth(1).getByText("To buy").waitFor();
			await shot("instructions");
			await board.click();
			await needs.getByRole("button", { name: "Owned · ESP32-C3 board", pressed: true }).waitFor();
			assert.equal(await needs.nth(1).getByText("To buy").count(), 0);
			const lamp = (await (await fetch(url + "/api/projects")).json()).find(({ id }: { id: string }) => id === "lamp");
			assert.deepEqual(
				lamp.parts.map(({ name, owned }: { name: string; owned: boolean }) => [name, owned]),
				[
					["ESP32-C3 board", true],
					["LED strip", false],
					["M3 heat-set inserts", false],
					["USB-C cable", true],
				],
			);
			await page.getByRole("button", { name: "Start" }).click();
			await canvas.and(page.locator("[data-step='0']")).waitFor();
			assert.match(page.url(), /[?&]step=1/);
			// A bought part comes in as its box, and the step names what it takes besides.
			await page.getByRole("button", { name: "Next" }).click();
			await current.getByText("Port towards the slot. Two screws hold it.").waitFor();
			// Not `allInnerTexts()`: WebKit has none while the step still unfolds.
			assert.deepEqual(await current.locator(".assembly-guide-part, .assembly-guide-side").allTextContents(), [
				"ESP32-C3 board",
				"2 × M3 screw",
				"Screwdriver",
				"from the top",
			]);
			await canvas.and(page.locator("[data-moved='1']")).waitFor();
			await shot("instructions-bought");
			await page.getByRole("button", { name: "Next" }).click();
			await current.getByText("Lip down. Press until it clicks on both long sides.").waitFor();
			assert.deepEqual(await current.locator(".assembly-guide-part").allTextContents(), ["Lid"]);
			await canvas.and(page.locator("[data-moved='2']")).waitFor();
			await shot("instructions-step");
			await page.keyboard.press("End");
			await current.getByText(/Knob runs into Lid/).waitFor();
			await page.locator(".assembly-guide-status", { hasText: "Check fit" }).waitFor();
			await canvas.and(page.locator("[data-moved='3']")).waitFor();
			await page.waitForTimeout(300);
			await shot("instructions-warning");
			await page.getByRole("button", { name: "Finish" }).click();
			await current.getByRole("heading", { name: "Built" }).waitFor();
			await page.getByRole("link", { name: "Back to the design" }).waitFor();
			// The end asks whether it went together, and keeps the answer with the instructions.
			const went = current.getByRole("group", { name: "How it went together" });
			assert.deepEqual(await went.getByRole("button").allTextContents(), ["Went together", "Had trouble"]);
			await page.waitForTimeout(300);
			await shot("instructions-end");
			await went.getByRole("button", { name: "Had trouble" }).click();
			await went.getByLabel("Outcome note").fill("The lid is tight.");
			await went.getByRole("button", { name: "Save", exact: true }).click();
			await went.getByText("The lid is tight.").waitFor();
			assert.equal(await went.locator("strong").innerText(), "Had trouble");
			await shot("instructions-result");
			await page.reload();
			await went.getByText("The lid is tight.").waitFor();
			// The project shows it on its way in, and from there the instructions end at the project.
			await page.goto(url + "/projects/lamp");
			const together = page.getByRole("link", { name: /Assembly instructions/ });
			await page.locator(".assembly-feedback").getByText("The lid is tight.", { exact: false }).waitFor();
			await together.getByText("4 steps").waitFor();
			await together.click();
			await page.getByRole("button", { name: "Start" }).waitFor();
			await page.keyboard.press("End");
			await page.getByRole("button", { name: "Finish" }).click();
			await page.getByRole("link", { name: "Back to the project" }).click();
			await page.waitForURL("**/projects/lamp");
			// Saying so in a chat starts one in the project.
			await page.goBack();
			await went.getByRole("button", { name: "Discuss" }).click();
			await page.waitForURL("**/projects/lamp/chat");
			assert.equal(await page.getByLabel("Message", { exact: true }).inputValue(), "About putting Cable box v1 together: Had trouble. The lid is tight.");
			await page.goto(url + "/designs/cable-box/instructions/" + "c".repeat(32) + "?step=3");
			await current.getByRole("heading", { name: "Put on the lid" }).waitFor();
			if (mobile) {
				// A swipe on the caption strip chooses the step it stops on.
				await page.locator(".assembly-guide-steps").evaluate((list) => list.scrollTo({ left: (list.children[4] as HTMLElement).offsetLeft }));
				await current.getByRole("heading", { name: "Push in the knob" }).waitFor();
				assert.match(page.url(), /[?&]step=4/);
			}
		});

		it("says what a page belongs to, and leads there without losing the chat it was opened from", async () => {
			await withoutSolidCraft();
			const crumbs = page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link");
			const guide = `/designs/cable-box/instructions/${"c".repeat(32)}`;
			for (const [path, title, places] of [
				["/projects/lamp", "Desk lamp", ["Projects"]],
				["/projects/gone", "Project", ["Projects"]],
				[guide, "Assembly instructions", ["Projects", "Desk lamp", "Cable box v1"]],
				["/designs/cable-box/instructions/0", "Assembly instructions", ["Projects", "Desk lamp", "Cable box"]],
				["/designs/headphone-hook/editor?v=2", "SolidCraft", ["Projects", "Desk lamp", "Headphone hook v2"]],
				["/remix?design=drill-guide&v=1", "Scale or move a hole", ["Projects", "Drill guide v1"]],
				["/chats/5/draft", "Open design", ["Drawer dividers for the workshop"]],
				["/designs/headphone-hook?chat=7", "Headphone hook", ["Projects", "Desk lamp"]],
				["/designs/gone", "Design", ["Projects"]],
				["/designs/headphone-hook/adjust?v=2", "Adjust", ["Projects", "Desk lamp", "Headphone hook v2"]],
				["/open", "Open a design", ["Projects"]],
				["/slicing", "New print", ["Printing"]],
				["/slicing?job=c3", "Print job", ["Printing"]],
				["/prints/jobs/41", "Print job", ["Printing"]],
				["/prints/history/gone", "Print job", ["Printing"]],
			] as const) {
				await start(path);
				await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
				// The project's name comes with the projects.
				await crumbs.nth(places.length - 1).waitFor();
				assert.deepEqual(await crumbs.allTextContents(), places, path);
			}
			// A project that is still loading already says so.
			await page.route("**/api/projects", () => {});
			await page.goto(`${url}/projects/lamp`);
			const loading = page.getByRole("main", { name: "Loading the project" });
			await loading.waitFor();
			assert.deepEqual(await crumbs.allTextContents(), ["Projects"]);
			assert.notEqual(await loading.evaluate((main) => getComputedStyle(main, "::after").content), "none");
			await page.unroute("**/api/projects");
			// The design's page is the one that was left, and its arrow still leads to the chat.
			await start("/chats/7");
			await page.evaluate(() => {
				const link = Object.assign(document.createElement("a"), { href: "/designs/cable-box?v=1&chat=7" });
				document.querySelector("main")!.append(link);
				link.click();
			});
			await page.getByRole("link", { name: /Cable box.*4 steps/ }).click();
			await crumbs.filter({ hasText: "Cable box v1" }).click();
			await page.waitForURL("**/designs/cable-box?v=1&chat=7");
			await arrow().click();
			await page.waitForURL("**/chats/7");
			// Opened directly, the breadcrumb is a plain link.
			await start(guide);
			await crumbs.filter({ hasText: "Cable box v1" }).click();
			await page.waitForURL("**/designs/cable-box?v=1");
		});

		it("streams an answer and stays at the end", async () => {
			await start("/", "reset?empty=1");
			await box.fill("How is it going?");
			await send.click();
			await page.getByText("On it…").waitFor();
			assert.equal(
				await page
					.locator(".entry.assistant")
					.first()
					.evaluate((el) => getComputedStyle(el, "::before").content),
				"none",
			);
			await shot("busy");
			await page.waitForTimeout(2800);
			assert.ok((await gap()) < 4);
			await shot("streaming");
			await page.getByText("On it…").waitFor({ state: "detached", timeout: 9000 });
			assert.equal(await box.inputValue(), "");
			assert.equal(await page.locator(".entry.user").count(), 1);
		});

		it("lays out a table in an answer without breaking a word", async () => {
			await start("/", "reset?empty=1");
			await box.fill("Where do the sensors go?");
			await send.click();
			const table = page.locator(".prose table");
			await table.getByRole("link", { name: "Adafruit SHT45 breakout #5665" }).waitFor({ timeout: 9000 });
			await page.getByText("On it…").waitFor({ state: "detached", timeout: 9000 });
			// A word that spans two lines was broken in it.
			const broken = await table.evaluate((table) =>
				[...table.querySelectorAll("th, td")].flatMap((cell) => {
					const words = [];
					const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
					for (let node = walker.nextNode(); node; node = walker.nextNode())
						for (const { 0: word, index } of node.textContent!.matchAll(/\S+/g)) {
							const range = document.createRange();
							range.setStart(node, index);
							range.setEnd(node, index + word.length);
							if (new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size > 1) words.push(word);
						}
					return words;
				}),
			);
			assert.deepEqual(broken, []);
			// The long column wraps instead of pushing the table wider than the chat.
			const { width, scroll } = await page.locator(".prose .table").evaluate((box) => ({ width: box.clientWidth, scroll: box.scrollWidth }));
			assert.ok(scroll <= width + 1, `the table is ${scroll - width}px too wide`);
			await table.scrollIntoViewIfNeeded();
			await shot("table");
		});

		it("keeps the place of a reader who scrolled up", async () => {
			await start();
			await box.fill("more");
			await send.click();
			await page.waitForTimeout(1800);
			await page.locator(".log").evaluate((log) => {
				log.dispatchEvent(new Event("wheel"));
				log.scrollTop = 100;
			});
			await page.waitForTimeout(1200);
			assert.equal(await page.locator(".log").evaluate((log) => log.scrollTop), 100);
			await page.locator(".latest").click();
			await page.waitForTimeout(300);
			assert.ok((await gap()) < 4);
		});

		it("shows Latest only for something new below a reader who scrolled up", async () => {
			await start();
			const latest = page.locator(".latest");
			await scrollTo(100);
			// Neither scrolling up nor a keyboard taking half the screen is news.
			const size = page.viewportSize()!;
			await page.setViewportSize({ width: size.width, height: size.height / 2 });
			await page.waitForTimeout(300);
			await page.setViewportSize(size);
			await page.waitForTimeout(300);
			assert.equal(await latest.count(), 0);
			await fake("busy");
			await latest.waitFor();
			const { height } = (await latest.boundingBox())!;
			assert.equal(height, 44);
			await latest.click();
			await latest.waitFor({ state: "detached" });
			await page.waitForTimeout(300);
			assert.ok((await gap()) < 4);
			await scrollTo(100);
			assert.equal(await latest.count(), 0);
		});

		it("keeps Latest when going back to a place in the chat, and drops it when the chat opens at its end", async () => {
			await start();
			await page.getByText("Not now").click();
			await page.locator(".approval").getByText("Declined").waitFor();
			await scrollTo(100);
			const latest = page.getByRole("button", { name: "Latest", exact: true });
			await fake("busy");
			await latest.waitFor();
			if (mobile) await openMenu(page);
			await page.getByRole("link", { name: "Projects", exact: true }).click();
			await page.waitForURL(url + "/projects");
			await page.locator(".menu").waitFor({ state: "detached" });
			await page.goBack();
			await page.locator(".approval").getByText("Declined").waitFor();
			await latest.waitFor();
			await page.waitForTimeout(300);
			assert.equal(await top(), 100);
			if (mobile) await openMenu(page);
			await page.getByRole("link", { name: "Projects", exact: true }).click();
			await page.waitForURL(url + "/projects");
			await page.locator(".menu").waitFor({ state: "detached" });
			if (mobile) await openMenu(page);
			await page.locator(".chat-link:visible").filter({ hasText: "I want a hook" }).click();
			await page.locator(".approval").getByText("Declined").waitFor();
			await latest.waitFor({ state: "detached" });
			assert.ok((await gap()) < 4);
		});

		it("doesn't scroll when the details of a stopped design open", async () => {
			await start("/chats/5");
			await fake("design?chat=5");
			await fake("design?chat=5&aborted");
			await page.waitForTimeout(300);
			const details = page.getByRole("button", { name: "Details" });
			const { y } = (await details.boundingBox())!;
			await details.click();
			await page.waitForTimeout(300);
			assert.equal((await details.boundingBox())!.y, y);
			await details.click();
			await page.waitForTimeout(300);
			assert.ok((await gap()) < 4);
		});

		it("references studio items by identity without sending the search text", async () => {
			await start("/chats/5");
			await box.fill("Compare a@b.test");
			assert.equal(await page.getByRole("listbox").count(), 0);
			await box.fill("Ask @someone");
			await page.getByText("No matching references.").waitFor();
			await box.press("Escape");
			assert.equal(await box.inputValue(), "Ask @someone");
			await page.getByRole("listbox").waitFor({ state: "detached" });
			await box.fill("Compare @headphone hook");
			await page.getByRole("option", { name: /Headphone hook v3/ }).waitFor();
			await box.press("Enter");
			await page.getByRole("button", { name: "Remove Headphone hook v3" }).waitFor();
			// On a slow machine the draft comes back only after more letters were typed, and must not replace them.
			const cdp = isWebkit ? null : await page.context().newCDPSession(page);
			await cdp?.send("Emulation.setCPUThrottlingRate", { rate: 4 });
			await page.keyboard.type(" with the older one and tell me");
			await cdp?.send("Emulation.setCPUThrottlingRate", { rate: 1 });
			await page.waitForTimeout(300);
			assert.equal(await box.textContent(), "Compare @Headphone hook v3 with the older one and tell me");
			await page.getByRole("button", { name: "Add", exact: true }).click();
			await page.getByRole("button", { name: /^Reference/ }).click();
			// The + menu has Designs for those. Typing @ finds all three.
			assert.equal(await page.getByRole("option", { name: /Design ·/ }).count(), 0);
			await page.getByRole("option", { name: /Desk lamp/ }).click();
			await page.getByRole("button", { name: "Remove Desk lamp" }).click();
			await page.keyboard.type("@printer doing");
			await page.getByRole("option", { name: /What is the printer doing/ }).click();
			await fake("fail?path=messages");
			await send.click();
			await page.getByText("The studio is restarting").waitFor();
			assert.equal(await box.locator("button").count(), 2);
			await send.click();
			await page.locator(".inline-message").waitFor({ state: "detached" });
			assert.deepEqual(await page.locator(".bubble .files li").allTextContents(), ["Headphone hook v3", "What is the printer doing?"]);
		});

		it("keeps the draft, its files and its id when sending fails", async () => {
			await start();
			await fake("fail?path=messages");
			await box.fill("Slice these");
			const [chooser] = await Promise.all([
				page.waitForEvent("filechooser"),
				(async () => (
					await page.getByRole("button", { name: "Add", exact: true }).click(),
					await page.getByRole("button", { name: /^Attach files/ }).click()
				))(),
			]);
			await chooser.setFiles([
				{ name: "a-rather-long-bracket-file-name-final-final.stl", mimeType: "model/stl", buffer: Buffer.from("solid") },
				{ name: "desk.jpg", mimeType: "image/jpeg", buffer: Buffer.from(await (await fetch(`${url}/api/pictures/a`)).arrayBuffer()) },
			]);
			await page.waitForTimeout(200);
			await send.click();
			await page.getByText("The studio is restarting").waitFor();
			await shot("send-failed");
			assert.equal(await box.inputValue(), "Slice these");
			assert.equal(await page.locator(".attachments li").count(), 2);
			assert.ok(await page.locator(".attachments img").evaluate((image) => (image as HTMLImageElement).naturalWidth > 0));
			await send.click();
			await page.locator(".attachments").waitFor({ state: "detached" });
			const ids = (await log()).filter((line) => line.startsWith("id "));
			assert.equal(ids.length, 2);
			assert.equal(ids[0], ids[1]);
			// Times the person says in the chat are read on this browser's clock.
			assert.ok((await log()).includes("zone Pacific/Kiritimati"));
		});

		for (const result of ["unconfirmed", "refused"]) {
			it(`guides a printer start that was ${result}`, async () => {
				await page.emulateMedia({ reducedMotion: "reduce" });
				await start("/chats/7", "reset?" + result);
				await page.locator(".approval .primary").click();
				const guide = page.getByRole("link", { name: "Developer Mode" });
				const advice = result === "unconfirmed" ? /Check the printer screen and plate/ : /printer refused the start/;
				await page.locator(".approval").getByText(advice).waitFor();
				assert.equal(await page.getByRole("link", { name: "Test control in Settings" }).getAttribute("href"), "/printer");
				if (result === "refused") await page.getByText(/stays queued until you approve it again/).waitFor();
				await guide.scrollIntoViewIfNeeded();
				await page.waitForTimeout(300);
				await shot("approval-" + result);
				await page.goto(url + "/prints");
				if (mobile && result === "unconfirmed") await page.locator(".column-picker button", { hasText: "Done" }).click();
				await page.locator(".item-note").getByText(advice).waitFor();
				await guide.waitFor();
				await shot("board-" + result);
				if (result === "unconfirmed") {
					await page.locator(".item", { has: guide }).getByRole("heading").getByRole("link").click();
					await page.locator(".print-page").getByText(advice).waitFor();
					await page.getByText("Estimate", { exact: true }).waitFor();
					await page.waitForTimeout(300);
					await shot("record-" + result);
				}
			});
		}

		it("sends one approval for two taps and follows the print", async () => {
			await start("/chats/7", "reset?overhang");
			const card = page.locator(".approval");
			// The warnings take a line until they are opened, and say how many there are.
			const warnings = card.getByText("Warnings (2)");
			const [overhang, filament] = [card.getByText(/The overhang may sag/), card.getByText(/Filament check is off/)];
			await warnings.waitFor();
			assert.ok((await overhang.isHidden()) && (await filament.isHidden()));
			await card.locator(".primary").scrollIntoViewIfNeeded();
			await scrollTo(1e6);
			await warnings.click();
			await overhang.waitFor();
			await filament.waitFor();
			// Opened at the end of the chat, they leave the buttons in sight.
			await page.waitForTimeout(400);
			const [answer, view] = [(await card.locator(".primary").boundingBox())!, (await page.locator(".log").boundingBox())!];
			assert.ok(answer.y + answer.height <= view.y + view.height);
			assert.equal(await page.locator(".latest").count(), 0);
			const settings = card.getByText("Print settings");
			const orientation = card.getByText("Turned 90° about X");
			assert.ok(await orientation.isHidden());
			await card.evaluate((node) => node.scrollIntoView({ block: "start" }));
			const top = async () => (await settings.boundingBox())!.y;
			const collapsed = await top();
			await settings.click();
			await orientation.waitFor();
			assert.equal(await top(), collapsed);
			await settings.click();
			await orientation.waitFor({ state: "hidden" });
			await card.locator(".primary").scrollIntoViewIfNeeded();
			await card.locator(".primary").evaluate((approve: HTMLButtonElement) => {
				approve.click();
				approve.click();
			});
			await page.waitForTimeout(50);
			for (const button of await page.locator(".approval .button").all()) assert.ok(await button.isDisabled());
			await shot("approval-tapped");
			const height = () => page.locator(".approval").evaluate((card) => (card as HTMLElement).offsetHeight);
			await page.getByText("Starting").first().waitFor();
			assert.equal(await warnings.count(), 0);
			// Once answered, the card in the chat is compact. The job's page keeps the facts.
			assert.equal(await card.locator("dl").count(), 0);
			await card.getByRole("link", { name: "Open print job: Headphone hook v3" }).waitFor();
			const before = await height();
			await page.getByText("Sending to the printer").waitFor();
			await page.locator(".approval").getByText("62%").waitFor();
			await shot("approval-printing");
			assert.ok((await log()).includes("GET /api/board"));
			assert.equal(await height(), before);
			await page.locator(".approval").getByText("Finished printing").waitFor();
			await shot("approval-done");
			const finished = await height();
			await card.click();
			await page.waitForURL("**/prints/jobs/41");
			await page.locator(".print-page").getByText("Turned 90° about X").waitFor();
			await arrow().click();
			await page.waitForURL(`${url}/chats/7`);
			await card.getByText("Finished printing").waitFor();
			assert.equal(await height(), finished);
			assert.equal(await card.locator("dl").count(), 0);
			assert.equal((await log()).filter((line) => line === "POST /api/decisions").length, 1);
		});

		it("shows which design a slice and a print are of, also once it is declined or its design is gone", async () => {
			await start();
			const loaded = (picture: Locator) => picture.evaluate((image: HTMLImageElement) => image.decode().then(() => image.checkVisibility()));
			const sliced = page.locator(".job-link", { hasText: "Sliced · 2 h 14 min, 38 g" });
			await sliced.getByText("Headphone hook v3").waitFor();
			assert.ok(await loaded(sliced.locator("img")));
			const card = page.locator(".approval");
			assert.ok(await loaded(card.locator(".approval-design img")));
			// The chat opens at the buttons, which are far below the top of the card on a phone.
			const [name, approve] = [card.getByText("Headphone hook v3"), card.locator(".primary")];
			await approve.scrollIntoViewIfNeeded();
			for (const part of [name, approve]) {
				const [box, log] = [(await part.boundingBox())!, (await page.locator(".log").boundingBox())!];
				assert.ok(box.y >= log.y && box.y + box.height <= log.y + log.height, "the design shows next to the buttons");
			}
			await page.getByText("Not now").click();
			await card.getByText("Declined").waitFor();
			await card.getByText("It stayed in the queue").waitFor();
			await page.locator(".entry.event", { hasText: "It stays in the queue until you approve it" }).getByRole("link", { name: "Headphone hook v3" }).click();
			await page.waitForURL("**/prints/jobs/41");
			const job = page.locator(".print-page");
			const design = page.getByRole("link", { name: "Open design: Headphone hook v3" });
			assert.ok(await loaded(design.locator("img")));
			// Side by side on a desktop.
			if (mobile) assert.ok((await design.boundingBox())!.y < (await job.getByText("2 h 14 min").boundingBox())!.y);
			assert.equal(await job.getByText("Filament check is off").count(), 0);
			await design.click();
			await page.waitForURL("**/designs/headphone-hook?v=3");
			await arrow().click();
			await page.waitForURL("**/prints/jobs/41");

			// A picture that doesn't load leaves its icon, and a deleted design leaves the name its file has.
			await page.route("**/api/pictures/**", (route) => route.fulfill({ status: 404 }));
			await page.goto(`${url}/chats/7`);
			await sliced.locator("img[data-broken]").waitFor({ state: "attached" });
			assert.ok(await sliced.locator(".design-picture .icon").isVisible());
			await page.unroute("**/api/pictures/**");
			await page.route("**/api/designs", (route) => route.fulfill({ json: [] }));
			await page.goto(`${url}/prints/jobs/41`);
			await job.getByText("Its design was deleted.").waitFor();
			await job.getByRole("heading", { name: "Headphone hook v3" }).waitFor();
			assert.equal(await design.count(), 0);
			await page.getByText("Layer 11 of 20").waitFor();
			await page.unroute("**/api/designs");
		});

		it("shows the plate live while it asks, and stops asking the camera once it is gone", async () => {
			await start();
			const stills = async () => (await log()).filter((line) => line === "GET /api/printers/1/camera.jpg").length;
			await page.waitForFunction(() => (document.querySelector<HTMLImageElement>(".approval .live-camera img")?.naturalWidth ?? 0) > 0);
			const shown = await stills();
			await page.waitForTimeout(2500);
			assert.ok((await stills()) - shown >= 2);
			if (mobile) await openMenu(page);
			await page.getByRole("link", { name: "Projects", exact: true }).click();
			await page.locator(".approval").waitFor({ state: "detached" });
			const left = await stills();
			await page.waitForTimeout(2500);
			assert.equal(await stills(), left);
		});

		it("lets a decision that failed be repeated", async () => {
			await start();
			await fake("fail?path=decisions");
			await page.getByText("Not now").click();
			await page.getByText("Your answer didn't get through").first().waitFor();
			await shot("toast");
			assert.ok(await page.getByText("Not now").isEnabled());
			await page.getByText("Not now").click();
			await page.locator(".approval").getByText("Declined").waitFor();
		});

		it("doesn't repeat the history after a reconnect", async () => {
			await start();
			const count = await page.locator(".entry").count();
			await fake("drop");
			await page.waitForTimeout(1000);
			assert.equal(await page.locator(".entry").count(), count);
			await fake("fail?path=events");
			await fake("drop");
			await page.waitForTimeout(4200);
			assert.equal(await page.locator(".entry").count(), count);
			assert.equal(await page.getByText("Reconnecting").count(), 0);
		});

		it("doesn't load the board from the chat when nothing prints", async () => {
			await start();
			await page.waitForTimeout(500);
			assert.ok(!(await log()).includes("GET /api/board"));
		});

		it("shows a design by what it makes, not by its tool calls", async () => {
			await start("/chats/5");
			await fake("design?chat=5");
			await page.getByText("Designing…").waitFor();
			assert.equal(await page.locator(".entries .pictures img").count(), 0);
			await page.waitForTimeout(300);
			await shot("designing");
			await fake("design?chat=5&done");
			await page.getByText("Designing…").waitFor({ state: "detached" });
			await page.locator(".job-link").filter({ hasText: "v3 · 62 × 40 × 48 mm" }).waitFor();
			// The design itself stands there, and no picture of it beside it.
			await page.locator(".chat-design canvas[data-triangles]").waitFor();
			assert.equal(await page.locator(".entries .pictures img").count(), 0);
			assert.equal(await page.getByText("design_id").count(), 0);
			await page.waitForTimeout(300);
			await shot("designed");
		});

		it("shows a picture of the design in the chat when 3D fails, and tries again", async () => {
			await fake("reset");
			await fake("requests?chat=5");
			await page.route("**/api/designs/hh/3/model.stl", (route) => route.fulfill({ status: 404 }));
			await page.goto(url + "/chats/5");
			const hook = page.locator(".chat-design").last();
			const retry = hook.getByRole("button", { name: "Retry 3D" });
			await retry.waitFor();
			await hook.locator(".chat-design-still img").evaluate((image: HTMLImageElement) => image.decode());
			await page.waitForTimeout(300);
			await shot("design-still");
			await page.unroute("**/api/designs/hh/3/model.stl");
			await retry.click();
			await hook.locator("canvas[data-triangles]").waitFor();
			assert.equal(await retry.count(), 0);
		});

		it("shows one design for each request, the newest in 3D, and lets the chat scroll past it", async () => {
			await fake("reset");
			await fake("requests?chat=5&times=12");
			await page.goto(url + "/chats/5");
			const cards = page.locator(".chat-design");
			await page.locator(".chat-design canvas[data-triangles]").waitFor();
			assert.equal(await cards.count(), 24);
			assert.equal(await page.locator(".log canvas").count(), 1, "older designs need no 3D view");
			const hook = cards.last();
			await hook.getByText("v3 · 62 × 40 × 48 mm").waitFor();
			await page.getByText("The hook slides over the desk").last().waitFor();
			await page.evaluate(() => document.fonts.ready);
			await page.waitForTimeout(400);
			assert.equal(await page.getByText("I’ll widen it").last().isVisible(), false);
			await shot("requests");
			await page.locator(".remarks summary").last().click();
			await page.getByText("I’ll widen it").last().waitFor();
			await shot("requests-notes");
			await page.locator(".remarks summary").last().click();

			// The assembly and the project are in the frame of their design.
			const box = cards.nth(22);
			assert.equal(await box.getByRole("link", { name: /^Assembly 4 steps/ }).getAttribute("href"), "/designs/cable-box/instructions/" + "c".repeat(32));
			await box.getByRole("link", { name: /^Project Desk lamp/ }).waitFor();

			const canvas = hook.locator("canvas");
			await canvas.scrollIntoViewIfNeeded();
			await page.waitForTimeout(300);
			const { x, y, width, height } = (await canvas.boundingBox())!;
			const middle = { x: x + width / 2, y: y + height / 2 };
			/** The middle of the view, wherever the chat stands. */
			const pixels = async () => {
				const now = (await canvas.boundingBox())!;
				return (await page.screenshot({ clip: { x: now.x + 60, y: now.y + height / 2 - 60, width: width - 120, height: 120 } })).toString("base64");
			};
			// Turning and scrolling need a real finger, which Playwright has in Chromium only.
			if (mobile && isWebkit) return;
			const still = await pixels();
			const before = await top();
			if (mobile) {
				const cdp = await page.context().newCDPSession(page);
				const swipe = async (dx: number, dy: number) => {
					const at = (step: number) => [{ x: middle.x + (dx * step) / 10, y: middle.y + (dy * step) / 10 }];
					await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
					for (let step = 1; step <= 10; step++) {
						await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(step) });
						await page.waitForTimeout(16);
					}
					await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
					await page.waitForTimeout(400);
				};
				await swipe(120, 0);
				assert.equal(await page.locator(".menu").count(), 0, "turning a design leaves the menu closed");
				assert.notEqual(await pixels(), still, "a sideways swipe turns the design");
				assert.equal(await top(), before);
				await swipe(0, 150);
			} else {
				await page.mouse.move(middle.x, middle.y);
				await page.mouse.wheel(0, -150);
				await page.waitForTimeout(400);
				assert.equal(await pixels(), still, "the wheel doesn't zoom");
				await page.mouse.wheel(0, 150);
				await page.waitForTimeout(400);
				await page.mouse.down();
				await page.mouse.move(middle.x + 80, middle.y, { steps: 5 });
				await page.mouse.up();
				await page.waitForTimeout(200);
				assert.notEqual(await pixels(), still, "dragging turns the design");
				await page.mouse.wheel(0, -150);
				await page.waitForTimeout(400);
			}
			assert.ok((await top()) < before - 80, "the chat scrolls past the design");
		});

		it("opens the studio's own links in the page and other sites' in a new tab", async () => {
			await start();
			const reply = page.locator(".prose").filter({ hasText: "Version 3 is ready" });
			const pages = page.context().pages().length;
			await reply.getByRole("button", { name: "its side" }).click();
			await page.locator(".zoom").waitFor();
			assert.ok((await page.locator(".zoom img").getAttribute("src"))!.endsWith("/v3/side.png"));
			await page.keyboard.press("Escape");
			await page.locator(".zoom").waitFor({ state: "detached" });
			assert.equal(await reply.getByRole("link", { name: "PLA creep" }).getAttribute("target"), "_blank");
			await reply.getByRole("link", { name: "the design" }).click();
			await page.waitForURL("**/designs/headphone-hook?v=3");
			assert.equal(page.context().pages().length, pages);
		});

		it("says in plain words that a design stopped, with the details one tap away", async () => {
			await start("/chats/5");
			await fake("design?chat=5");
			await fake("design?chat=5&aborted");
			const stopped = page.getByRole("alert").filter({ hasText: "The design stopped before it finished." });
			await stopped.waitFor();
			assert.equal(await page.getByText("was aborted", { exact: false }).count(), 0);
			await page.waitForTimeout(300);
			await shot("design-stopped");
			await stopped.getByRole("button", { name: "Details" }).click();
			await stopped.getByText("Tool batch was aborted", { exact: false }).waitFor();
			await shot("design-stopped-details");
			// The way on is the message box, as after any answer.
			assert.ok(await box.isEditable());
		});

		it("queues, stops and shows a failure", async () => {
			await start();
			await fake("busy");
			await page.getByText("Next up").waitFor();
			await shot("queued");
			await page.getByLabel("Stop the answer").click();
			await page.getByText("On it…").waitFor({ state: "detached" });
			await box.fill("fail please");
			await send.click();
			await page.getByText("The model is overloaded").waitFor();
			await shot("failure");
		});

		/** Opens a chat from the list, which a phone has in its menu. */
		const openChat = async (title: string) => {
			if (mobile) await openMenu(page);
			await page.locator(".chat-link:visible").filter({ hasText: title }).click();
			await page.waitForURL("**/chats/*");
			await page.locator(".menu").waitFor({ state: "detached" });
		};
		const chatActions = () => page.getByRole("button", { name: "Chat actions" });
		const chooseChatAction = async (name: string) => {
			await chatActions().click();
			await page.locator(".design-actions").getByRole("button", { name, exact: true }).click();
		};
		const newChat = async () => {
			if (mobile) await openMenu(page);
			await page.getByRole("link", { name: "New chat" }).click();
		};

		it("starts a chat with the first message, and only one when it is sent again", async () => {
			await start("/");
			await box.fill("A box for my drill bits");
			await fake("fail?path=messages");
			await send.click();
			await page.getByText("The studio is restarting").waitFor();
			assert.equal(new URL(page.url()).pathname, "/");
			await send.click();
			await page.waitForURL("**/chats/*");
			await page.locator(".entry.user").getByText("A box for my drill bits").waitFor();
			assert.equal(await page.locator(".chat-title").innerText(), "A box for my drill bits");
			assert.equal(await page.locator(".entry.user").count(), 1);
			if (mobile) await openMenu(page);
			assert.equal(await page.locator(".chat-link:visible").count(), 4);
			assert.match(await page.locator(".chat-link:visible").first().innerText(), /A box for my drill bits/);
			await page.waitForTimeout(200);
			await shot("chats");
		});

		it("keeps each chat's answer, draft and place", async () => {
			await start("/chats/5");
			await box.fill("How is it going?");
			await send.click();
			await page.getByText("On it…").waitFor();
			await box.fill("Half a thought");
			await newChat();
			await page.locator(".welcome").waitFor();
			assert.equal(await chatActions().count(), 0);
			if (!mobile) assert.equal(await page.evaluate(() => document.activeElement?.tagName), "TEXTAREA");
			assert.equal(await box.inputValue(), "");
			assert.equal(await page.getByText("On it…").count(), 0);
			await box.fill("Another thought");
			await openChat("25 mm desk");
			await page.getByText("Version 3 is ready").waitFor();
			assert.equal(await box.inputValue(), "");
			await page.waitForTimeout(200);
			assert.ok((await gap()) < 4);
			assert.equal(await page.locator(".latest").count(), 0);
			await openChat("Drawer dividers");
			await page.getByText("If it wobbles").waitFor();
			assert.equal(await page.locator(".entry.user").count(), 2);
			assert.equal(await box.inputValue(), "Half a thought");
			await page.goBack();
			await page.getByText("Version 3 is ready").waitFor();
			await newChat();
			assert.equal(await box.inputValue(), "Another thought");
		});

		it("offers to reload when it comes back to a studio with a newer build, and keeps the message", async () => {
			await start("/chats/5");
			await page.getByLabel("Message", { exact: true }).fill("Half a thought");
			let build = "";
			let revision = "";
			await page.route(`${url}/open`, async (route) => {
				if (!build) return route.continue();
				const response = await route.fetch();
				const html = (await response.text())
					.replace(/<meta name="revision"[^>]*>/, "")
					.replace(/\/assets\/index-[^"]+\.js/, `/assets/index-${build}.js`)
					.replace("</head>", (end) => (revision ? `<meta name="revision" content="${revision}">${end}` : end));
				await route.fulfill({ response, body: html });
			});
			// As a phone does with an app that was in the background.
			const comeBack = async () => {
				const asked = page.waitForResponse(`${url}/open`);
				await page.evaluate(() => {
					const { now } = Date;
					const hide = (hidden: boolean) => {
						Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
						document.dispatchEvent(new Event("visibilitychange"));
					};
					hide(true);
					Date.now = () => now() + 60_000;
					hide(false);
					Date.now = now;
				});
				await asked;
				await page.waitForTimeout(300);
			};
			const toast = page.locator(".toast");
			await comeBack();
			assert.equal(await toast.count(), 0, "the same build says nothing");
			build = "newer";
			await comeBack();
			await toast.getByText("Brozzle updated").waitFor();
			await toast.getByText("Fresh off the plate.", { exact: true }).waitFor();
			await toast.getByRole("button", { name: "Dismiss" }).click();
			await toast.waitFor({ state: "detached" });
			await comeBack();
			assert.equal(await toast.count(), 0, "a dismissed build isn't offered again");
			build = "release";
			revision = "v1.2.3";
			await comeBack();
			await toast.getByText("Studio v1.2.3, fresh off the plate.").waitFor();
			await shot("updated-release");
			build = "newest";
			revision = "v1.2.4-nightly.1";
			await comeBack();
			await toast.getByText("Studio v1.2.4-nightly.1, fresh off the plate.").waitFor();
			await shot("updated");
			await page.waitForTimeout(6000);
			const loaded = page.waitForEvent("load");
			await toast.getByRole("button", { name: "Reload" }).click();
			await loaded;
			assert.equal(new URL(page.url()).pathname, "/chats/5");
			assert.equal(await page.getByLabel("Message", { exact: true }).inputValue(), "Half a thought");
			// Closing the page under a route that is still answering would throw.
			await page.unrouteAll({ behavior: "wait" });
		});

		it("opens the menu with a swipe to the right across the chat, on a phone only", async () => {
			await start();
			const menu = page.locator(".menu");
			// Playwright has a real finger in Chromium only. In WebKit the page is told of one.
			const cdp = isWebkit ? null : await page.context().newCDPSession(page);
			const swipe = async (target: Locator, dx: number, dy: number) => {
				const { x, y, width, height } = (await target.boundingBox())!;
				const from = { x: x + width / 3, y: y + height / 2 };
				for (let step = 0; step <= 11; step++) {
					const type = step === 0 ? "touchStart" : step === 11 ? "touchEnd" : "touchMove";
					const at = { x: from.x + (dx * step) / 10, y: from.y + (dy * step) / 10 };
					if (cdp) await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: step === 11 ? [] : [at] });
					else
						await target.evaluate(
							(node, { type, touches }) => node.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches })),
							{ type: type.toLowerCase(), touches: step === 11 ? [] : [{ identifier: 0, clientX: at.x, clientY: at.y }] },
						);
					await page.waitForTimeout(16);
				}
				await page.waitForTimeout(400);
			};
			const chat = page.locator(".log");
			if (!mobile) {
				await swipe(chat, 200, 0);
				assert.equal(await menu.count(), 0, "the chats are next to the page already");
				return;
			}
			const before = await top();
			// A thumb that scrolls drifts to the side.
			await swipe(chat, 70, 200);
			if (cdp) assert.ok((await top()) < before - 80, "the chat scrolls");
			assert.equal(await menu.count(), 0, "scrolling leaves the menu closed");
			await swipe(chat, -200, 0);
			assert.equal(await menu.count(), 0, "a swipe to the left leaves the menu closed");
			await swipe(chat, 25, 0);
			assert.equal(await menu.count(), 0, "a short move leaves the menu closed");

			// A wide table scrolls back first, and opens the menu once it is at its start.
			await chat.evaluate((log) => {
				const table = document.createElement("div");
				table.className = "table";
				table.id = "wide";
				table.innerHTML = '<div style="width: 1200px; height: 120px"></div>';
				log.querySelector(".log-content")!.append(table);
				table.scrollIntoView();
				table.scrollLeft = 300;
			});
			const table = page.locator("#wide");
			await swipe(table, 200, 0);
			assert.equal(await menu.count(), 0, "a table scrolled sideways keeps the swipe");
			await table.evaluate((node) => node.scrollTo(0, 0));
			await swipe(table, 200, 0);
			await menu.waitFor();
			await menu.getByRole("button", { name: "Close the menu" }).click();
			await menu.waitFor({ state: "detached" });

			await swipe(chat, 200, 20);
			await menu.waitFor();
			assert.equal(await menu.evaluate((node) => node.getBoundingClientRect().left), 0);
			await shot("menu-swiped");
			await menu.getByRole("button", { name: "Close the menu" }).click();
			await menu.waitFor({ state: "detached" });
			await start("/");
			await swipe(chat, 200, 0);
			await menu.waitFor();
		});

		it("renames the open chat and moves it to a project", async () => {
			await start("/chats/5");
			await chooseChatAction("Rename");
			const name = page.getByRole("textbox", { name: "Chat name" });
			assert.equal(await name.inputValue(), "Drawer dividers for the workshop");
			await name.fill("PETG dividers");
			await shot("chat-rename");
			await page.getByRole("button", { name: "Save", exact: true }).click();
			const title = page.getByRole("heading", { name: "PETG dividers", level: 1 });
			await title.waitFor();
			await chooseChatAction("Move to project");
			const picker = page.getByRole("combobox", { name: "Project" });
			assert.equal(await picker.inputValue(), "");
			await picker.selectOption({ label: "Drawer dividers" });
			await shot("chat-move");
			await page.getByRole("button", { name: "Move", exact: true }).click();
			const project = page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Drawer dividers" });
			await project.waitFor();
			await page.reload();
			await title.waitFor();
			assert.equal(await project.getAttribute("href"), "/projects/drawers");
			await shot("chat-moved");
			await chooseChatAction("Move to project");
			assert.equal(await picker.inputValue(), "drawers");
			await picker.selectOption({ label: "No project" });
			await page.getByRole("button", { name: "Move", exact: true }).click();
			await project.waitFor({ state: "detached" });
			await title.waitFor();
		});

		it("deletes the open chat only after confirmation", async () => {
			await start("/chats/5");
			await chooseChatAction("Delete");
			const confirm = page.getByRole("alertdialog");
			await confirm.waitFor();
			await shot("chat-delete");
			await confirm.getByRole("button", { name: "Cancel" }).click();
			await confirm.waitFor({ state: "hidden" });
			assert.ok(!(await log()).includes("POST /api/chats/delete"));
			await chooseChatAction("Delete");
			const remove = confirm.getByRole("button", { name: "Delete", exact: true });
			await fake("fail?path=chats/delete");
			await remove.click();
			await confirm.getByText(/The studio is restarting/).waitFor();
			assert.equal(new URL(page.url()).pathname, "/chats/5");
			await shot("chat-delete-failed");
			await remove.click();
			await page.locator(".welcome").waitFor();
			await page.goto(url + "/chats/5");
			await page.getByText("Chat missing").waitFor();
			assert.equal(await chatActions().count(), 0);
		});

		it("archives and unarchives the open chat from its header", async () => {
			await start("/chats/5");
			const archive = page.getByRole("button", { name: "Archive", exact: true });
			await chatActions().click();
			await archive.waitFor();
			const [text, background] = await archive.evaluate((button) => [
				getComputedStyle(button).color,
				getComputedStyle(button.closest(".design-actions")!).backgroundColor,
			]);
			assert.notEqual(text, background);
			assert.equal(await page.locator(".design-actions").getByText("New chat", { exact: true }).count(), 0);
			await shot("chat-actions");
			await page.keyboard.press("Escape");
			await archive.waitFor({ state: "hidden" });
			await chatActions().click();
			await Promise.all([page.waitForResponse("**/api/chats/archive"), archive.click()]);
			await page.locator(".toast").getByText("Chat archived").waitFor();
			await page.waitForURL("**/chats/3");
			await archive.waitFor({ state: "hidden" });

			await page.goto(url + "/chats/5");
			await chatActions().click();
			const unarchive = page.getByRole("button", { name: "Unarchive", exact: true });
			await unarchive.waitFor();
			await shot("chat-actions-archived");
			await unarchive.click();
			await unarchive.waitFor({ state: "hidden" });
			await page.locator(".archived-toggle").waitFor({ state: "detached" });
			await chatActions().click();
			await archive.waitFor();
			assert.equal(new URL(page.url()).pathname, "/chats/5");
		});

		it("archives a chat from the list, takes it back with Undo, and brings it back from Archived", async () => {
			await start("/chats/5");
			if (mobile) await openMenu(page);
			const rows = page.locator(".chat-list:not(.archived) .chat-row:visible");
			const titles = await rows.locator(".chat-name").allInnerTexts();
			const open = await page.locator(".chat-link[aria-current]:visible").innerText();
			const other = titles.find((title) => title !== open)!;
			const row = rows.filter({ hasText: other });
			if (mobile) {
				// A phone has no hover: a finger pulls the row to the left.
				const { x, y, width, height } = (await row.boundingBox())!;
				// Playwright has a real finger in Chromium only. In WebKit the page is told of one.
				const cdp = isWebkit ? null : await page.context().newCDPSession(page);
				const touch = async (type: "touchStart" | "touchMove" | "touchEnd", dx = 0) => {
					const at = { x: x + width - 20 - dx, y: y + height / 2 };
					if (cdp) await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [at] });
					else await row.dispatchEvent(type.toLowerCase(), { touches: type === "touchEnd" ? [] : [{ identifier: 0, clientX: at.x, clientY: at.y }] });
				};
				await touch("touchStart");
				for (let dx = 10; dx <= 160; dx += 10) await touch("touchMove", dx);
				await touch("touchEnd");
				assert.ok(await page.locator(".menu").isVisible(), "pulling a row leaves the menu open");
			} else {
				await row.hover();
				const button = row.getByRole("button", { name: `Archive “${other}”` });
				assert.equal(await button.getAttribute("title"), "Archive");
				await button.click();
			}
			await page.locator(".toast").getByText("Chat archived").waitFor();
			assert.equal(new URL(page.url()).pathname, "/chats/5", "the open chat stays open");
			assert.deepEqual(
				await rows.locator(".chat-name").allInnerTexts(),
				titles.filter((title) => title !== other),
			);
			assert.ok((await log()).includes("POST /api/chats/archive"));
			await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
			await page.locator(".toast").waitFor({ state: "detached" });
			await page.waitForFunction((n) => document.querySelectorAll(".chat-list:not(.archived) .chat-row").length >= n, titles.length);
			assert.deepEqual(await rows.locator(".chat-name").allInnerTexts(), titles);

			// The open one: the chat below takes its place.
			const current = page.locator(".chat-row:visible").filter({ has: page.locator("[aria-current]") });
			if (!mobile) await current.hover();
			await current.locator(".chat-archive").dispatchEvent("click");
			const next = titles[titles.indexOf(open) + 1] ?? titles[titles.indexOf(open) - 1];
			await page.waitForFunction((title) => document.querySelector(".chat-title")?.textContent === title, next);
			const toggle = page.locator(".archived-toggle:visible");
			if (mobile) {
				await page.locator(".menu").waitFor({ state: "detached" });
				await openMenu(page);
			}
			const footerGap = await toggle.evaluate(
				(button) => button.closest(".side")!.querySelector("footer")!.getBoundingClientRect().top - button.getBoundingClientRect().bottom,
			);
			assert.ok(footerGap >= 0 && footerGap <= 12, `Archived sits ${footerGap}px above the footer`);
			await toggle.click();
			const archived = page.locator(".chat-list.archived .chat-row:visible");
			assert.deepEqual(await archived.locator(".chat-name").allInnerTexts(), [open]);
			await archived.locator(".chat-archive").dispatchEvent("click");
			await page.locator(".archived-toggle").waitFor({ state: "detached" });
			assert.deepEqual(await rows.locator(".chat-name").allInnerTexts(), titles);
		});

		it("expires each archive notice without losing its Undo time", async () => {
			await page.clock.install();
			await start();
			if (mobile) await openMenu(page);
			const older = "What is the printer doing?";
			const newer = "Drawer dividers for the workshop";
			const toasts = page.getByRole("region", { name: "Notifications" });
			const notice = (title: string) => toasts.getByRole("dialog", { name: "Chat archived" }).filter({ hasText: title });
			async function archive(title: string) {
				const button = page.getByRole("button", { name: `Archive “${title}”` }).filter({ visible: true });
				if (mobile) await button.press("Enter");
				else {
					await button.locator("..").hover();
					await button.click();
				}
				await notice(title).waitFor();
			}
			await archive(older);
			await page.clock.runFor(3000);
			await archive(newer);
			if (mobile) {
				await notice(newer).getByRole("button", { name: "Dismiss" }).tap();
				await notice(newer).waitFor({ state: "detached" });
				await page.clock.runFor(6000);
				await notice(older).waitFor({ state: "detached", timeout: 1000 });
			} else {
				await notice(newer).hover();
				// The older notice already used 3 of its 8 seconds, so 6 seconds would expire it if it were still counting down.
				await page.clock.runFor(6000);
				assert.equal(await toasts.getByRole("dialog").count(), 2, "hover holds the notices open");
				await page.keyboard.press("F6");
				await page.keyboard.press("Tab");
				await page.keyboard.press("Tab");
				const undo = notice(newer).getByRole("button", { name: "Undo" });
				assert.equal(await undo.evaluate((button) => button === document.activeElement), true);
				await page.mouse.move(500, 80);
				await page.clock.runFor(6000);
				assert.equal(await toasts.getByRole("dialog").count(), 2, "keyboard focus holds the notices open after the mouse leaves");
				await page.keyboard.press("F6");
				await page.clock.runFor(6000);
				await notice(older).waitFor({ state: "detached", timeout: 1000 });
				assert.equal(await notice(newer).count(), 1, "the older notice doesn't take the newer one with it");
				await page.clock.runFor(3000);
				await notice(newer).waitFor({ state: "detached" });
			}
		});

		it("gives an error that happens again while it still shows its full reading time", async () => {
			await page.clock.install();
			await start();
			await page.route("**/api/chats/archive", (route) =>
				route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "The studio is busy" }) }),
			);
			if (mobile) await openMenu(page);
			const button = page.getByRole("button", { name: "Archive “What is the printer doing?”" }).filter({ visible: true });
			// A closing toast stays in the page until its exit ran.
			const error = page.locator(".toast:not([data-ending-style])", { hasText: "The studio is busy" });
			async function fail() {
				const refused = page.waitForResponse("**/api/chats/archive");
				await button.press("Enter");
				await refused;
				// The paused clock still lets the studio draw.
				await page.waitForTimeout(100);
				await error.waitFor();
			}
			await fail();
			await page.clock.runFor(7000);
			await fail();
			await page.clock.runFor(9000);
			await page.waitForTimeout(100);
			assert.equal(await error.count(), 1, "the repeat doesn't take over what was left of the first one's time");
			await page.clock.runFor(2000);
			await error.waitFor({ state: "detached", timeout: 2000 });
		});

		it("shows a print in the chat that asked for it, and points there from the others", async () => {
			await start("/chats/5");
			await page.locator(".entry.user").waitFor();
			assert.equal(await page.locator(".approval").count(), 0);
			await fake("busy?chat=3");
			await page.waitForTimeout(100);
			await shot("print-elsewhere");
			await page.locator(".notice").click();
			await page.waitForURL("**/chats/7");
			await page.locator(".approval").waitFor();
			assert.equal(await page.locator(".notice").count(), 0);
		});

		it("says when a chat doesn't exist", async () => {
			await start("/chats/99");
			await page.getByText("Chat missing").waitFor();
			await page.locator("main").getByRole("link", { name: "New chat" }).click();
			await page.locator(".welcome").waitFor();
		});

		it("opens the old chat list address as a new chat", async () => {
			await start("/chats");
			await page.locator(".welcome").waitFor();
		});

		it("keeps Settings secondary in the phone menu and highlights the current page in the desktop sidebar", async () => {
			const cog = page.locator(".side footer").getByRole("link", { name: "Settings" }).filter({ visible: true });
			// The sidebar on a wide screen, the menu on a narrow one.
			async function pointAt(path: string) {
				await start(path);
				if (mobile) await openMenu(page);
				const paint = () => cog.evaluate((link) => [getComputedStyle(link).backgroundColor, getComputedStyle(link).color]);
				const still = await paint();
				await cog.hover();
				await page.waitForTimeout(300);
				return { still, hovered: await paint() };
			}
			const open = await pointAt("/agents");
			if (mobile) {
				assert.equal(open.still[0], "rgb(255, 253, 246)");
				assert.deepEqual((await pointAt("/chats/7")).still, open.still);
				return;
			}
			assert.equal(open.still[0], "rgb(255, 210, 31)");
			assert.deepEqual(open.hovered, open.still);
			// Elsewhere the pointer turns the sidebar's cog and name yellow.
			assert.deepEqual((await pointAt("/chats/7")).hovered, ["rgba(0, 0, 0, 0)", "rgb(255, 210, 31)"]);
		});

		it("keeps the Mac download at the foot of the desktop sidebar", { skip: mobile }, async () => {
			await start();
			const link = page.getByRole("link", { name: "Download for Mac" });
			assert.equal(await link.getAttribute("href"), "https://github.com/peelar/brozzle/releases/latest/download/brozzle-macos-arm64.zip");
			assert.ok(
				await link.evaluate((el) => el.parentElement === el.closest(".rail")?.lastElementChild && innerHeight - el.getBoundingClientRect().bottom < 32),
			);
			await shot("sidebar");
		});

		it("hides sidebar shortcuts as devices join a standalone studio", { skip: mobile }, async () => {
			const devices = ["Chrome Macintosh"];
			await page.route(/\/settings\?devices$/, (route) =>
				route.fulfill({
					json: {
						studio: { name: "Workshop", address: "studio.example.com", mac: false, here: false },
						sessions: devices.map((userAgent, i) => ({ id: String(i), current: i === 0, userAgent, createdAt: new Date().toISOString() })),
					},
				}),
			);
			await start("/chats/7?workspace");
			const rail = page.locator(".rail");
			const connect = rail.getByRole("link", { name: "Connect a device" });
			const download = rail.getByRole("link", { name: "Download for Mac" });
			await connect.waitFor();
			await download.waitFor();
			devices.push("Safari iPhone");
			await connect.waitFor({ state: "detached", timeout: 10_000 });
			assert.ok(await download.isVisible(), "a mobile or Mac browser is not the Mac app");
			devices.push("Chrome Macintosh Electron/45.0.0");
			await download.waitFor({ state: "detached", timeout: 10_000 });
			assert.ok(await rail.getByRole("link", { name: "Settings" }).isVisible());
		});

		it("opens a new chat from the Brozzle logo", async () => {
			await start("/chats/5");
			if (mobile) await openMenu(page);
			const logo = page.getByRole("link", { name: "Brozzle", exact: true });
			await logo.locator("img").evaluate((img: HTMLImageElement) => img.decode());
			await logo.click();
			await page.waitForURL(url + "/");
			await box.waitFor();
			if (!mobile) assert.equal(await page.locator(".chat .bar").isVisible(), false);
			await page.getByRole("dialog", { name: "Menu" }).waitFor({ state: "detached" });
		});

		it("goes everywhere from one menu on a phone", { skip: !mobile }, async () => {
			const menu = page.getByRole("dialog", { name: "Menu" });
			const button = page.getByRole("button", { name: "Menu" });
			const place = async () => JSON.stringify(await button.boundingBox());
			await start("/chats/5");
			const first = await place();
			await openMenu(page);
			assert.deepEqual(await menu.getByRole("link").evaluateAll((links) => links.map((link) => (link.ariaLabel ?? link.textContent!).slice(0, 15))), [
				"Brozzle",
				"Projects",
				"Printing",
				"I want a hook f",
				"Drawer dividers",
				"What is the pri",
				"New chat",
				"Settings",
			]);
			assert.equal(await menu.locator("[aria-current]").innerText(), "Drawer dividers for the workshop");
			assert.equal(await menu.locator(".menu-scroll").evaluate((el) => el.scrollWidth - el.clientWidth), 0, "Long chat titles must leave status icons in view");
			const rows = await menu.locator(".chat-link").evaluateAll((links) => links.map((link) => link.getBoundingClientRect().top));
			assert.equal(rows[1]! - rows[0]!, 44);
			await shot("menu");
			await page.keyboard.press("Escape");
			await menu.waitFor({ state: "detached" });
			assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Menu");
			await openMenu(page);
			await menu.getByRole("button", { name: "Close the menu" }).click();
			await menu.waitFor({ state: "detached" });
			await openMenu(page);
			await page.touchscreen.tap(380, 400);
			await menu.waitFor({ state: "detached" });
			assert.equal(new URL(page.url()).pathname, "/chats/5");

			for (const [name, path] of [
				["Projects", "/projects"],
				["Printing", "/prints"],
				["Settings", "/agents"],
			] as const) {
				await openMenu(page);
				await menu.getByRole("link", { name }).click();
				await page.waitForURL(url + path);
				await menu.waitFor({ state: "detached" });
				await page.getByRole("heading", { level: 1, name }).waitFor();
				await page.locator(".notice").waitFor();
				if (name !== "Projects") continue;
				// The page that is open closes it too.
				await openMenu(page);
				await menu.getByRole("link", { name }).click();
				await menu.waitFor({ state: "detached" });
			}
			await openMenu(page);
			await shot("menu-connections");
			await page.goBack();
			await page.waitForURL(`${url}/prints`);
			await menu.waitFor({ state: "detached" });
			await page.goBack();
			await page.waitForURL(`${url}/projects`);
			await page.goBack();
			await page.waitForURL(`${url}/chats/5`);
			assert.equal(await menu.count(), 0);
			assert.equal(await place(), first);
			// A page below another one has its way back there instead.
			await page.goto(`${url}/designs/headphone-hook`);
			await page.getByRole("link", { name: "Project", exact: true }).waitFor();
			assert.equal(await button.count(), 0);
			// And one without a bar still has the menu.
			await page.goto(`${url}/zzz/y`);
			await openMenu(page);
		});

		it("keeps the menu and the message box out of the way of the phone's edges", { skip: !mobile }, async () => {
			await fake("reset");
			await page.addInitScript(() =>
				addEventListener("DOMContentLoaded", () => document.documentElement.setAttribute("style", "--safe-top: 59px; --safe-bottom: 34px")),
			);
			await page.goto(`${url}/chats/5`);
			await page.locator(".entry.user").waitFor();
			const edges = (selector: string) =>
				page.locator(selector).evaluate((element) => [element.getBoundingClientRect().top, innerHeight - element.getBoundingClientRect().bottom]);
			assert.ok((await edges(".menu-button"))[0]! >= 59);
			assert.ok((await edges(".prompt"))[1]! >= 20);
			await openMenu(page);
			assert.ok((await edges(".menu header .icon-button"))[0]! >= 59);
			assert.ok((await edges(".menu footer .primary"))[1]! >= 20);
			assert.ok((await edges('.menu footer [aria-label="Settings"]'))[1]! >= 20);
			await shot("menu-safe-areas");
		});

		it("scales a plain shape from Adjust, and leaves designs with dimensions to them", async () => {
			await start("/designs/drill-guide");
			await page.getByRole("button", { name: "Design actions" }).click();
			await page.getByRole("button", { name: "Share", exact: true }).waitFor();
			assert.equal(
				await page
					.locator(".design-actions")
					.getByText(/repair|remix/i)
					.count(),
				0,
			);
			await shot("design-actions");
			await page.keyboard.press("Escape");
			await page.getByRole("link", { name: "Adjust" }).click();
			await page.getByText("This design has no named dimensions.").waitFor();
			await shot("plain-shape-adjust");
			await page.getByRole("link", { name: "Scale or move a hole" }).click();
			await page.getByRole("heading", { name: "Scale or move a hole" }).waitFor();
			assert.match(page.url(), /\/remix\?design=drill-guide&v=1$/);
			await start("/designs/headphone-hook/adjust");
			await page.getByRole("button", { name: "More span" }).waitFor();
			assert.equal(await page.getByRole("link", { name: "Scale or move a hole" }).count(), 0);
		});

		it("offers to repair an opened STL only when its mesh is broken", async () => {
			const block = readFileSync(join(import.meta.dirname, "../../verify/fixtures/block.stl"));
			const count = (stl: Buffer, n: number) => (stl.writeUInt32LE(n, 80), stl);
			const triangles = block.readUInt32LE(80);
			const files = {
				clean: block,
				duplicate: count(Buffer.concat([block, block.subarray(84, 134)]), triangles + 1),
				open: count(Buffer.from(block.subarray(0, -50)), triangles - 1),
			};
			const openFile = async (name: keyof typeof files) => {
				await start("/open");
				assert.equal(await page.getByRole("link", { name: /repair/i }).count(), 0);
				const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Choose a file" }).click()]);
				await chooser.setFiles({ name: `${name}.stl`, mimeType: "model/stl", buffer: files[name] });
				await page.getByText("This design has no named dimensions.").or(page.getByText("Span")).first().waitFor();
				await page.waitForTimeout(300);
			};
			await openFile("clean");
			assert.equal(await page.locator(".mesh-faults").count(), 0);
			await shot("open-stl-clean");
			await openFile("open");
			await page.getByText("This mesh isn't watertight: it has gaps along 3 edges. Close them in a mesh editor, then open it again.").waitFor();
			assert.equal(await page.getByRole("button", { name: "Repair" }).count(), 0);
			await shot("open-stl-gaps");
			await openFile("duplicate");
			await page.getByText("This mesh has 1 duplicate face, so it may not save as a solid.").waitFor();
			await shot("open-stl-broken");
			await page.getByRole("button", { name: "Repair" }).click();
			await page.waitForURL("**/designs/duplicate-repaired?v=1");
			await page.getByRole("heading", { name: "duplicate repaired" }).waitFor();
		});

		it("shows a design's views and versions, downloads it and takes it to the chat", async () => {
			await start("/designs/headphone-hook");
			await page.getByRole("button", { name: "View 1 of" }).click();
			await page.getByRole("button", { name: "Design version v3" }).click();
			await page.getByRole("list", { name: "Versions" }).getByRole("button", { name: /^v2/ }).click();
			await page.getByRole("button", { name: "Design version v2" }).waitFor();
			await page.getByRole("list", { name: "Versions" }).waitFor({ state: "hidden" });
			await page.waitForURL(/v=2/);
			assert.equal(await page.getByRole("button", { name: "View 1 of" }).getAttribute("aria-pressed"), "true");
			const [download] = await Promise.all([page.waitForEvent("download"), page.getByLabel("Download STL").click()]);
			assert.equal(download.suggestedFilename(), "model.stl");
			await page.getByLabel("Enlarge the picture").click();
			await page.waitForTimeout(150);
			await shot("zoom");
			await page.keyboard.press("Escape");
			await page.locator(".zoom").waitFor({ state: "detached" });
			const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download source" }).click()]);
			assert.match(file.suggestedFilename(), /model\.json$/);
			const actions = page.getByRole("button", { name: "Design actions" });
			await actions.click();
			const share = page.getByRole("button", { name: "Share", exact: true });
			await share.waitFor();
			await page.keyboard.press("Escape");
			await share.waitFor({ state: "hidden" });
			await actions.click();
			await page.getByRole("button", { name: "Discuss in a new chat" }).waitFor();
			await page.waitForTimeout(200);
			await shot("menu-new-chat");
			await page.getByRole("button", { name: "Discuss in a new chat" }).click();
			await page.waitForURL(`${url}/`);
			assert.equal(await box.inputValue(), "About Headphone hook v2 (headphone-hook): ");
			assert.equal(await page.evaluate(() => document.activeElement?.tagName), "TEXTAREA");
			await shot("discuss");
			await page.goBack();
			await page.getByRole("heading", { name: "Headphone hook" }).waitFor();
			await page.goto(`${url}/designs/nope`, { waitUntil: "networkidle" });
			await page.getByText("Design missing").waitFor();
			await page.goto(`${url}/zzz/y`);
			await page.getByText("Dead end").waitFor();
		});

		it("starts Design checks collapsed even when findings need review", async () => {
			await start("/designs/headphone-hook");
			const summary = page.locator("summary").filter({ hasText: "Design checks" });
			const open = () => summary.evaluate((el) => (el.parentElement as HTMLDetailsElement).open);
			const collapsed = async (version: number) => {
				await summary.getByText(`v${version} · 1 to review · 1 uncertain`).waitFor();
				assert.equal(await open(), false);
			};
			await collapsed(3);
			await summary.click();
			await page.getByText("The wall at the lip is thinner than 1.2 mm.").waitFor();
			await page.getByRole("button", { name: "Locate on model" }).click();
			await page.getByRole("button", { name: "Hide location" }).waitFor();
			assert.equal(await open(), true);
			await summary.press("Enter");
			await collapsed(3);
			await summary.click();
			await page.getByRole("button", { name: "Design version v3" }).click();
			await page.getByRole("list", { name: "Versions" }).getByRole("button", { name: /^v2/ }).click();
			await collapsed(2);
			await summary.click();
			await page.reload();
			await collapsed(2);
			await page.goto(`${url}/designs/headphone-hook`);
			// Looking at a version leaves the design on the one it was on.
			await collapsed(3);
		});

		/** Marks up the design's view and takes it to the chat, with the button that says where it goes. */
		async function markUp(name: string, button: string, hint: string) {
			await page.locator(".stage canvas[data-triangles]").waitFor();
			assert.equal(await page.getByLabel("View in 3D").getAttribute("aria-pressed"), "true");
			await page.getByRole("button", { name: "Mark up" }).click();
			const pad = page.getByRole("img", { name: "Draw on the design" });
			await pad.waitFor();
			await page.getByText(hint).waitFor();
			// Drawing has the one primary: the design's own buttons step aside.
			assert.equal(await page.locator(".design .button.primary").count(), 1);
			for (const other of ["Download STL", "Adjust", "Slice"]) assert.equal(await page.getByRole("link", { name: other }).count(), 0, other);
			const discuss = page.getByRole("button", { name: button });
			assert.ok(await discuss.isDisabled());
			const { x, y, width, height } = (await pad.boundingBox())!;
			await page.mouse.move(x + width * 0.2, y + height * 0.8);
			await page.mouse.down();
			await page.mouse.move(x + width * 0.4, y + height * 0.9, { steps: 8 });
			await page.mouse.up();
			await shot(name);
			await discuss.click();
		}
		/** The picture is the model as it was turned, with the line over it. */
		const attached = () =>
			page.locator(".attachments img").evaluate(async (image: HTMLImageElement) => {
				await image.decode();
				const canvas = document.createElement("canvas");
				canvas.width = image.naturalWidth;
				canvas.height = image.naturalHeight;
				const context = canvas.getContext("2d")!;
				context.drawImage(image, 0, 0);
				const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
				let ink = 0;
				let model = 0;
				for (let i = 0; i < data.length; i += 4) {
					const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
					if (r > 200 && g < 90 && b > 70) ink++;
					if (r > 180 && g > 150 && b < 90) model++;
				}
				return { ink: ink > 100, model: model > 1000, opaque: data[3] === 255 };
			});

		it("shows a design in 3D, and takes a view of it marked up to a new chat", async () => {
			await start("/designs/headphone-hook");
			await markUp("markup", "Discuss in a new chat", "then say what you mean in a new chat");
			await page.waitForURL(`${url}/`);
			assert.equal(await box.inputValue(), "About Headphone hook v3 (headphone-hook): ");
			assert.deepEqual(await attached(), { ink: true, model: true, opaque: true });
			await page.waitForTimeout(300);
			await shot("markup-new-chat");
		});

		it("takes a marked up view back to the chat the design was opened from", async () => {
			await start("/chats/7");
			await box.fill("The lip again.");
			await page.locator(".job-link").filter({ hasText: "v3 · 62 × 40 × 48 mm" }).click();
			await page.waitForURL(/\/designs\/headphone-hook\?v=3&chat=7$/);
			// Another version still goes back to that chat.
			await page.getByRole("button", { name: "Design version v3" }).click();
			await page.getByRole("list", { name: "Versions" }).getByRole("button", { name: /^v2/ }).click();
			await page.waitForURL(/v=2&chat=7$/);
			// The menu says it goes back there too.
			await page.getByRole("button", { name: "Design actions" }).click();
			await page.getByRole("button", { name: "Discuss in the chat" }).waitFor();
			await page.waitForTimeout(200);
			await shot("menu-from-chat");
			await page.keyboard.press("Escape");
			await markUp("markup-from-chat", "Add to the chat", "then say what you mean back in “I want a hook for my headphones");
			await page.waitForURL(`${url}/chats/7`);
			assert.equal(await box.inputValue(), "The lip again.\n\nAbout Headphone hook v2 (headphone-hook): ");
			assert.deepEqual(await attached(), { ink: true, model: true, opaque: true });
			await page.locator(".entries .entry").first().waitFor();
			await page.waitForTimeout(300);
			await shot("markup-back-in-chat");
			// Back is the design, where it was.
			await page.goBack();
			await page.waitForURL(/v=2&chat=7$/);
		});

		it("goes back from a design to the place in the chat it was opened from", async () => {
			await start("/projects");
			if (mobile) await openMenu(page);
			await page.locator(".chat-link:visible").filter({ hasText: "I want a hook" }).click();
			await page.waitForURL(`${url}/chats/7`);
			const saved = page.locator(".job-link").filter({ hasText: "v3 · 62 × 40 × 48 mm" });
			await saved.waitFor();
			await box.fill("Make the lip thicker.");
			const left = 300;
			await scrollTo(left);
			assert.ok((await gap()) > 200);
			const isBack = async () => {
				await page.waitForURL(`${url}/chats/7`);
				await saved.waitFor();
				await page.waitForTimeout(300);
				assert.equal(await top(), left);
				assert.equal(await box.inputValue(), "Make the lip thicker.");
			};
			await saved.click();
			await page.waitForURL(/v=3&chat=7$/);
			assert.match((await arrow().getAttribute("aria-label"))!, /^I want a hook for my headphones/);
			await shot("design-from-chat");
			await arrow().click();
			await isBack();
			await shot("back-in-chat");
			// The arrow and the browser's Back are one step, so the design is still ahead.
			await page.goForward();
			await page.waitForURL(/v=3&chat=7$/);
			await page.goBack();
			await isBack();

			// What is done on the design's own pages, or a reload, doesn't lose the way back.
			await saved.click();
			await page.getByRole("button", { name: "Design version v3" }).click();
			await page.getByRole("list", { name: "Versions" }).getByRole("button", { name: /^v2/ }).click();
			await page.waitForURL(/v=2&chat=7$/);
			await page.getByRole("button", { name: "View 1 of" }).click();
			await page.getByRole("link", { name: "Adjust" }).click();
			await page.waitForURL(/\/adjust\?v=2$/);
			assert.equal(await arrow().getAttribute("aria-label"), "Headphone hook");
			await arrow().click();
			await page.waitForURL(/v=2&chat=7$/);
			await page.reload();
			await page.getByRole("button", { name: "Design version v2" }).waitFor();
			await arrow().click();
			await isBack();
		});

		it("deletes a saved design from the projects list after confirmation", async () => {
			await start("/projects");
			const link = page.getByRole("link", { name: /^Drill guide v1/ });
			const actions = page.getByRole("button", { name: "Actions for Drill guide" });
			await actions.scrollIntoViewIfNeeded();
			await shot("design-list");
			if (mobile && !isWebkit) {
				const { x, y, height } = (await link.boundingBox())!;
				const cdp = await page.context().newCDPSession(page);
				const point = (dx: number) => ({ x: x + 36 + dx, y: y + height / 2 });
				await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(0)] });
				for (let dx = 10; dx <= 70; dx += 10) {
					await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point(dx)] });
				}
				await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
				await cdp.detach();
			} else await actions.click();

			const menu = page.getByRole("dialog", { name: "Drill guide", exact: true });
			await menu.waitFor();
			await shot("design-list-menu");
			await menu.getByRole("button", { name: "Delete" }).click();
			const confirm = page.getByRole("alertdialog", { name: "Delete Drill guide?" });
			await confirm.waitFor();
			await shot("design-list-confirm");
			await confirm.getByRole("button", { name: "Cancel" }).click();
			await confirm.waitFor({ state: "hidden" });
			await link.waitFor();

			await actions.click();
			await menu.getByRole("button", { name: "Delete" }).click();
			await confirm.getByRole("button", { name: "Delete" }).click();
			await actions.waitFor({ state: "detached" });
			await page.getByRole("link", { name: "Recently deleted" }).waitFor();
			assert.equal(new URL(page.url()).pathname, "/projects");
			await shot("design-list-deleted");
		});

		it("selects and deletes designs in bulk from the projects list", async () => {
			await start("/projects");
			const actions = page.getByRole("button", { name: "Actions for Drill guide" });
			const menu = page.getByRole("dialog", { name: "Drill guide", exact: true });
			const guide = page.getByRole("checkbox", { name: "Drill guide" });
			const shelf = page.getByRole("checkbox", { name: "Shelf bracket" });
			const foot = page.getByRole("checkbox", { name: /^Spool dryer foot/ });
			const bar = page.locator(".bulk-designs");
			const confirm = page.getByRole("alertdialog");

			await actions.click();
			await menu.getByRole("button", { name: "Select" }).click();
			await bar.getByText("1 selected").waitFor();
			if (!mobile) assert.ok(await guide.evaluate((row) => row === document.activeElement));
			await bar.getByRole("button", { name: "Cancel" }).click();
			await bar.waitFor({ state: "detached" });

			const link = page.getByRole("link", { name: /^Drill guide v1/ });
			if (mobile && !isWebkit) {
				await link.scrollIntoViewIfNeeded();
				const { x, y, height } = (await link.boundingBox())!;
				const cdp = await page.context().newCDPSession(page);
				await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x + 36, y: y + height / 2 }] });
				await guide.waitFor();
				await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
				await cdp.detach();
			} else {
				await actions.click();
				await menu.getByRole("button", { name: "Select" }).click();
			}
			assert.equal(await guide.getAttribute("aria-checked"), "true");
			await shelf.click({ modifiers: mobile ? [] : ["Shift"] });
			assert.equal(await foot.getAttribute("aria-checked"), mobile ? "false" : "true");
			if (mobile) await foot.tap();
			await bar.getByText("3 selected").waitFor();
			await shot("bulk-designs-selected");

			await bar.getByRole("button", { name: "Delete" }).click();
			await confirm.getByRole("heading", { name: "Delete 3 designs?" }).waitFor();
			await shot("bulk-designs-confirm");
			await page.keyboard.press("Escape");
			await confirm.waitFor({ state: "hidden" });
			await bar.getByText("3 selected").waitFor();
			assert.equal(await shelf.getAttribute("aria-checked"), "true");
			if (!mobile) {
				await page.keyboard.press("Escape");
				await bar.waitFor({ state: "detached" });
				await actions.click();
				await menu.getByRole("button", { name: "Select" }).click();
				await shelf.click({ modifiers: ["Shift"] });
			}

			await bar.getByRole("button", { name: "Delete" }).click();
			// A refused request only leaves that design in the selection for Retry.
			await page.route(
				"**/api/designs/delete",
				async (route) => {
					if (route.request().postDataJSON().design === "drill-guide") {
						await route.fulfill({ status: 409, json: { error: "Try again." } });
					} else await route.continue();
				},
				{ times: 1 },
			);
			await confirm.getByRole("button", { name: "Delete" }).click();
			await confirm.getByText("Couldn’t delete the remaining design.", { exact: false }).waitFor();
			await shot("bulk-designs-retry");
			await confirm.getByRole("button", { name: "Retry" }).click();
			await bar.waitFor({ state: "detached" });
			await actions.waitFor({ state: "detached" });
			await page.getByRole("link", { name: "Recently deleted" }).click();
			for (const name of ["Drill guide", "Shelf bracket", "Spool dryer foot with a rather long name"]) {
				await page.getByRole("button", { name: `Restore ${name}` }).waitFor();
			}
			await shot("bulk-designs-deleted");
		});

		it("goes back from every other page to where it was opened", async () => {
			// The old address of the list of designs.
			await start("/designs");
			await page.waitForURL(`${url}/projects`);
			await page.getByRole("link", { name: /Drill guide/ }).click();
			await page.waitForURL("**/designs/drill-guide");
			assert.equal(await arrow().getAttribute("aria-label"), "All projects");
			await arrow().click();
			await page.waitForURL(`${url}/projects`);

			await start("/chats/7");
			await page.getByRole("link", { name: "Cable clip" }).click();
			await page.waitForURL(`${url}/prints/jobs/40`);
			assert.match((await arrow().getAttribute("aria-label"))!, /^I want a hook/);
			await arrow().click();
			await page.waitForURL(`${url}/chats/7`);
			await page.locator(".job-link").filter({ hasText: "Sliced" }).click();
			await page.waitForURL(/\/slicing\?job=/);
			assert.match((await arrow().getAttribute("aria-label"))!, /^I want a hook/);
			await arrow().click();
			await page.waitForURL(`${url}/chats/7`);

			// A job from the board goes back to it, also by way of the job's design.
			await start("/prints");
			await page
				.getByRole("region", { name: "Queue", exact: true })
				.getByRole("link", { name: /Headphone hook/ })
				.click();
			await page.waitForURL("**/prints/history/queue-21");
			await page.getByRole("link", { name: "Open design" }).click();
			await page.waitForURL("**/designs/headphone-hook?v=3");
			assert.equal(await arrow().getAttribute("aria-label"), "Print job");
			await arrow().click();
			await page.waitForURL("**/prints/history/queue-21");
			assert.equal(await arrow().getAttribute("aria-label"), "Printing");
			await arrow().click();
			await page.waitForURL(`${url}/prints`);
		});

		it("goes back from a print job to its card, where the chat was left", async () => {
			await start();
			const card = page.locator(".approval");
			await card.locator(".primary").click();
			await card.getByText("62%").waitFor();
			await card.getByText("Finished printing").waitFor();
			await scrollTo((await top()) - 75);
			const place = async () => ({ top: await top(), card: await card.boundingBox() });
			const left = await place();
			for (const leave of [() => arrow().click(), () => page.goBack()]) {
				await card.getByRole("link", { name: /^Open print job/ }).click();
				await page.waitForURL("**/prints/jobs/41");
				await page.locator(".print-page").waitFor();
				await leave();
				await page.waitForURL(`${url}/chats/7`);
				await card.waitFor();
				await page.waitForTimeout(300);
				assert.deepEqual(await place(), left);
				assert.equal(await card.locator("dl").count(), 0);
			}
		});

		it("goes from a page opened directly to the page it belongs under", async () => {
			for (const [path, label, to] of [
				["/designs/headphone-hook", /^Project$/, "/projects/lamp"],
				["/designs/drill-guide", /^All projects$/, "/projects"],
				["/designs/headphone-hook?v=3&chat=7", /^I want a hook/, "/chats/7"],
				["/designs/headphone-hook/adjust?v=3", /^Headphone hook$/, "/designs/headphone-hook?v=3"],
				["/prints/jobs/41", /^I want a hook/, "/chats/7"],
				["/prints/history/gone", /^Printing$/, "/prints"],
				["/projects/lamp", /^All projects$/, "/projects"],
			] as const) {
				const fresh = await page.context().newPage();
				await fresh.goto(url + path);
				await fresh
					.locator(".bar .back")
					.and(fresh.getByRole("link", { name: label }))
					.click({ timeout: 5000 });
				await fresh.waitForURL(url + to);
				await fresh.close();
			}
		});

		it("adds a design to the message from the + menu, chosen by its picture", async () => {
			await start("/chats/5");
			await box.fill("Like this one:");
			const designs = page.getByRole("dialog", { name: "Designs" });
			const choose = async () => {
				await page.getByRole("button", { name: "Add", exact: true }).click();
				await page.getByRole("button", { name: /^Designs/ }).click();
				await designs.waitFor();
			};
			await choose();
			// Nothing was designed in this chat, so nothing is chosen yet.
			const add = designs.getByRole("button", { name: "Add to message" });
			assert.ok((await add.isDisabled()) && (await designs.getByRole("button", { name: "Draw on it" }).isDisabled()));
			await designs.getByRole("button", { name: /^Cable box/ }).click();
			await shot("designs");
			await add.click();
			await designs.waitFor({ state: "detached" });
			await page.getByRole("button", { name: "Remove Cable box v1" }).waitFor();
			await page.keyboard.type(" but taller");
			assert.equal(await box.textContent(), "Like this one: @Cable box v1 but taller");
			await choose();
			await designs.getByRole("button", { name: /^Cable box/ }).click();
			assert.ok(await designs.getByRole("button", { name: "In the message" }).isDisabled());
			await page.keyboard.press("Escape");
			await designs.waitFor({ state: "detached" });
			await send.click();
			await page.locator(".bubble .files").getByText("Cable box v1").waitFor();
		});

		it("draws on a design from the + menu, and answers the agent's ask for a drawing", async () => {
			// The page of the open design has the same message box. The drawing is made in the chat.
			await start("/chats/7/draft");
			await box.fill("The lip again.");
			await page.getByRole("button", { name: "Add", exact: true }).click();
			await page.getByRole("button", { name: /^Designs/ }).click();
			const designs = page.getByRole("dialog", { name: "Designs" });
			assert.match((await designs.locator("[aria-pressed=true]").textContent())!, /^Headphone hook/);
			await designs.getByRole("button", { name: "Draw on it" }).click();
			await page.waitForURL(`${url}/chats/7`);
			const draw = async (button: string) => {
				await page.locator(".chat-markup canvas[data-triangles]").waitFor();
				await page.getByRole("button", { name: "Draw on this view" }).click();
				const pad = page.getByRole("img", { name: "Draw on the design" });
				await pad.scrollIntoViewIfNeeded();
				const { x, y, width, height } = (await pad.boundingBox())!;
				await page.mouse.move(x + width * 0.2, y + height * 0.8);
				await page.mouse.down();
				await page.mouse.move(x + width * 0.4, y + height * 0.9, { steps: 8 });
				await page.mouse.up();
				await page.getByRole("button", { name: button }).click();
			};
			await draw("Add to the message");
			await page.locator(".attachments img").waitFor();
			assert.equal(await box.inputValue(), "The lip again.\n\nAbout Headphone hook v3 (headphone-hook): ");
			assert.deepEqual(await attached(), { ink: true, model: true, opaque: true });
			// The agent's own ask goes back to its call, not into the message.
			await fake("ask?chat=7&tool=ask_markup");
			await page.getByRole("heading", { name: "Draw where it’s too tight" }).waitFor();
			await draw("Send drawing");
			await page.getByText("Got it: the inside of the lip").waitFor();
			assert.equal(await page.locator(".chat-markup").count(), 0);
			assert.equal(await box.inputValue(), "The lip again.\n\nAbout Headphone hook v3 (headphone-hook): ");
		});

		it("answers the agent's question with one tap, or with a message typed instead", async () => {
			await start("/chats/5");
			await fake("suggestions?chat=5&question");
			const replies = page.getByRole("group", { name: "Suggested replies" });
			await replies.waitFor();
			assert.deepEqual(await replies.getByRole("button").allTextContents(), [
				"Animals",
				"Simple shapes",
				"Symbols",
				"A mix, you pick what prints best at this size",
			]);
			// Every answer is above the message box, without scrolling.
			const boxTop = (await box.boundingBox())!.y;
			for (const one of await replies.getByRole("button").all()) {
				const { y, height } = (await one.boundingBox())!;
				assert.ok(y >= 0 && y + height <= boxTop);
			}
			await replies.getByRole("button", { name: "Symbols" }).click();
			await page.locator(".entry.user").getByText("Symbols", { exact: true }).waitFor();
			assert.equal(await replies.count(), 0);
			await page.locator(".working").waitFor({ state: "detached" });
			await fake("suggestions?chat=5&question");
			await replies.waitFor();
			await box.fill("Letters after all");
			await send.click();
			await page.locator(".entry.user").getByText("Letters after all", { exact: true }).waitFor();
			assert.equal(await replies.count(), 0);
		});

		it("sends a next reply in one press without replacing drafts or displacing print approval", async () => {
			await start("/chats/7");
			await fake("suggestions?chat=7");
			const suggestions = page.getByRole("group", { name: "Suggested replies" });
			await page.getByText("Slicing the board timed out. Nothing was queued or started.").waitFor();
			await page.getByRole("button", { name: "Plate is clear, print it" }).waitFor();
			assert.equal(await suggestions.count(), 0);
			await box.fill("Check the hook's clearance");
			if (mobile) await openMenu(page);
			await page.getByRole("link", { name: "Drawer dividers for the workshop" }).click();
			await page.waitForURL("**/chats/5");

			await fake("suggestions?chat=5");
			await suggestions.waitFor();
			assert.deepEqual(await suggestions.getByRole("button").allTextContents(), ["Retry slicing the board", "Estimate the board with a coarser layer height"]);
			await box.fill("I have a different idea");
			await suggestions.waitFor({ state: "detached" });
			await box.clear();
			const reply = "Retry slicing the board";
			const next = suggestions.getByRole("button", { name: reply });
			if (mobile) await next.tap();
			else await next.click();
			await page.locator(".entry.user").getByText(reply, { exact: true }).waitFor();
			await page.locator(".working").waitFor({ state: "detached" });
			assert.equal(await box.inputValue(), "");
			assert.equal(await suggestions.count(), 0, "the previous turn's suggestions expire");
			await page.goBack();
			await page.getByRole("button", { name: "Plate is clear, print it" }).waitFor();
			assert.equal(await box.inputValue(), "Check the hook's clearance");
			assert.deepEqual(
				(await log()).filter((line) => /^POST \/api\/(messages|decisions)$/.test(line)),
				["POST /api/messages"],
			);
		});

		it("offers a project that only a tap creates, or adds to one, and folds away when dismissed", async () => {
			await start("/chats/5");
			await fake("ask?chat=5&tool=offer_project");
			const offer = page.getByRole("region", { name: "Project" });
			await offer.getByText("This sounds like a project").waitFor();
			// Create is the one primary, first; dismissing is a text button.
			assert.deepEqual(await offer.locator("button").evaluateAll((buttons) => buttons.map((b) => [b.className, b.textContent])), [
				["button primary", "Create project"],
				["text-button", "Not now"],
			]);
			await offer.getByRole("button", { name: "Create project" }).click();
			await page.getByText("Saved the Air Cube project").waitFor();
			assert.equal(await offer.count(), 0);
			// The header names the project from here on, so the save is a line, as is the fact the agent kept with the project.
			await page.locator(".chat .bar").getByRole("link", { name: "Air Cube" }).waitFor();
			assert.deepEqual(await page.locator(".log p.meta").filter({ hasText: "Air Cube" }).allInnerTexts(), [
				"Kept in Air Cube",
				"Noted in Air Cube: The cube is 60 mm on each side.",
			]);
			assert.equal(await page.getByRole("link", { name: "Noted in Air Cube" }).getAttribute("href"), "/projects/cube?view=notes");
			await fake("ask?chat=5&tool=offer_project&project=lamp");
			await offer.getByRole("button", { name: "Add to Desk lamp" }).waitFor();
			await offer.getByRole("button", { name: "Not now" }).click();
			await page.getByText("Not kept in a project").waitFor();
			assert.equal(await offer.count(), 0);
		});

		it("offers a race that only a tap starts, between the models the person chooses", async () => {
			await start("/chats/5");
			await fake("ask?chat=5&tool=offer_race");
			const offer = page.getByRole("region", { name: "Race between models" });
			const models = offer.getByRole("combobox");
			await offer.getByText("Race: Headphone stand").waitFor();
			await shot("race-offer-three");
			assert.equal(await models.count(), 3);
			// A model that races already isn't on the other lists.
			await models.nth(2).locator("option", { hasText: "GPT-6.1 Sol" }).waitFor({ state: "attached" });
			assert.equal(await models.nth(2).locator("option", { hasText: "GPT-6.3 Astra" }).count(), 0);
			await models.nth(2).selectOption({ label: "GPT-6.1 Sol" });
			await offer.getByRole("button", { name: "Add a model" }).click();
			assert.equal(await models.count(), 4);
			assert.equal(await offer.getByRole("button", { name: "Add a model" }).count(), 0, "four fill the race");
			await shot("race-offer");
			await offer.getByRole("button", { name: "Leave out GPT-6.2 Sol" }).click();
			await offer.getByRole("button", { name: "Start the race" }).click();
			const race = page.getByRole("region", { name: "Race: Headphone stand" });
			await race.waitFor();
			assert.equal(await offer.count(), 0);
			assert.deepEqual(await race.locator(".race-lane strong").allInnerTexts(), ["GPT-6.3 Astra", "GPT-6.1 Sol", "GPT-6 Luna"]);
			await fake("ask?chat=5&tool=offer_race");
			await offer.getByRole("button", { name: "Not now" }).click();
			await page.getByText("No race", { exact: true }).waitFor();
		});

		it("shows a race live, each design in 3D when looked at, and goes on with the picked one", async () => {
			await start("/chats/5");
			await fake("ask?chat=5&tool=offer_race");
			await page.getByRole("button", { name: "Start the race" }).click();
			const race = page.getByRole("region", { name: "Race: Headphone stand" });
			const lane = (name: string) => race.getByRole("button", { name });
			await race.getByText("The shape appears here as it is built.").waitFor();
			await lane("GPT-6 Luna Thinking").waitFor();
			await fake("race?chat=5&to=shapes");
			await race.locator("canvas[data-triangles]").waitFor();
			await lane("GPT-6.2 Sol Designing").click();
			await race.getByRole("img", { name: "GPT-6.2 Sol’s design in 3D" }).waitFor();
			await race.locator(".race-still img:not([hidden])").nth(1).waitFor();
			assert.equal(await race.getByRole("button", { name: "Pick this one" }).count(), 0, "nothing to pick before it is saved");
			await fake("race?chat=5&to=first");
			await race.getByText("1 of 3 ready").waitFor();
			await race.getByText("Two flat parts that slide together.").waitFor();
			await race.getByRole("button", { name: "Stop" }).waitFor();
			await fake("race?chat=5&to=over");
			await race.getByRole("button", { name: "Stop" }).waitFor({ state: "detached" });
			await lane("GPT-6 Luna No design").click();
			await race.getByText("The model ran out of tokens.").waitFor();
			await shot("race-failed");
			await lane("GPT-6.3 Astra Ready in 3 min").click();
			await race.getByRole("button", { name: "Pick this one" }).click();
			await lane("GPT-6.3 Astra Your pick").waitFor();
			await page.getByText("Picked the design of GPT-6.3 Astra.").waitFor();
			await lane("GPT-6.2 Sol").click();
			await race.getByRole("button", { name: "Pick this one instead" }).waitFor();
			await shot("race-other-pick");
			assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
			// It is all there again after a reload.
			await page.reload();
			await lane("GPT-6.3 Astra Your pick").waitFor();
			// The person may change their mind, and may delete a design they didn't go on with.
			await lane("GPT-6.2 Sol").click();
			await race.getByRole("button", { name: "Pick this one instead" }).click();
			await lane("GPT-6.2 Sol Your pick").waitFor();
			assert.ok((await page.request.post(`${url}/api/designs/delete`, { data: { design: "headphone-hook" } })).ok());
			await page.reload();
			await lane("GPT-6.3 Astra Deleted").click();
			await race.getByText("Its design was deleted.").waitFor();
			assert.equal(await race.getByRole("button", { name: /^Pick/ }).count(), 0);
			await shot("race-deleted");
		});

		it("fits a race of four, and stops it", async () => {
			await start("/chats/5");
			await fake("ask?chat=5&tool=offer_race");
			await page.getByRole("button", { name: "Add a model" }).click();
			await page.getByRole("button", { name: "Start the race" }).click();
			const race = page.getByRole("region", { name: "Race: Headphone stand" });
			await fake("race?chat=5&to=first");
			await race.getByText("1 of 4 ready").waitFor();
			await race.locator("canvas[data-triangles]").waitFor();
			await shot("race-four");
			const boxes = await race.locator(".race-lane").evaluateAll((lanes) => lanes.map((lane) => lane.getBoundingClientRect().toJSON() as DOMRect));
			assert.equal(new Set(boxes.map(({ top }) => top)).size, mobile ? 2 : 1, "two rows on a phone");
			for (const { left, right } of boxes) assert.ok(left >= 0 && right <= page.viewportSize()!.width);
			await race.getByRole("button", { name: "Stop" }).click();
			await race.getByRole("button", { name: "GPT-6 Luna Stopped" }).click();
			await race.getByText("It was stopped before it had a design.").waitFor();
			assert.equal(await race.getByRole("button", { name: "Stop", exact: true }).count(), 0);
			await shot("race-stopped");
		});

		it("opens the original chat behind a recalled observation", async () => {
			await start("/chats/3");
			await page.getByRole("link", { name: /Drawer dividers for the workshop Read past chat/ }).click();
			await page.waitForURL(`${url}/chats/5`);
			await page.getByText(/dividers slid right in with 0.35 mm/).waitFor();
			assert.ok(!(await log()).includes("POST /api/messages"));
		});

		it("shows what a reply did more than once a single time, while it works and in an old chat", async () => {
			await start("/chats/7");
			await fake("recalls?chat=7&past=5,5,5");
			const reads = page.getByRole("link", { name: "Drawer dividers for the workshop Read past chat" });
			await reads.waitFor();
			assert.equal(await reads.count(), 1);
			await fake("recalls?chat=7&past=3,5&also&failed");
			// Several chats share one line, which opens to a link to each.
			const several = page.locator(".past-chats");
			await several.getByText("Read 2 past chats").waitFor();
			await page.getByRole("alert").getByText("Couldn’t read that chat.").waitFor();
			await page.locator(".working").waitFor();
			const repeated = [page.getByText("Design checks"), page.getByRole("link", { name: /Fit check/ }), page.getByText("It needs eight M3 screws.")];
			for (const step of repeated) {
				await step.first().waitFor();
				assert.equal(await step.count(), 1);
			}
			assert.equal(await page.getByText("Already noted.").count(), 0);
			const links = several.getByRole("link");
			assert.equal(await links.first().isVisible(), false);
			if (mobile) await several.locator("summary").tap();
			else await several.locator("summary").press("Enter");
			await links.first().waitFor();
			assert.deepEqual(await links.allInnerTexts(), ["Drawer dividers for the workshop", "What is the printer doing?"]);
			// It stays open as the reply goes on.
			await fake("recalls?chat=7&past=5&done");
			await page.getByText("Eight M3 screws, and two spare.").waitFor();
			assert.ok(await links.first().isVisible());
			await page.reload();
			await several.getByText("Read 2 past chats").waitFor();
			assert.equal(await several.count(), 1);
			for (const step of repeated) {
				await step.first().waitFor();
				assert.equal(await step.count(), 1);
			}
			await several.locator("summary").click();
			await links.first().click();
			await page.waitForURL(`${url}/chats/5`);
		});

		it("opens only the newest Done row by default and lets older rows reveal their details", async () => {
			await start("/prints");
			if (mobile) await page.locator(".column-picker button", { hasText: "Done" }).tap();
			const done = page.getByRole("region", { name: "Done", exact: true });
			await done.getByText("12 min", { exact: true }).waitFor();
			await done.getByText("Failed", { exact: true }).waitFor();
			await done.getByText("Cancelled", { exact: true }).waitFor();
			const note = done.getByText("Came off the plate at layer 41");
			const other = done.getByText("48 min", { exact: true });
			assert.equal(await note.isVisible(), false);
			assert.equal(await other.isVisible(), false);

			const toggle = done.getByLabel(/^Print details for Vase, spiral mode/);
			const reveal = () => (mobile ? toggle.tap() : toggle.press("Enter"));
			await reveal();
			await note.waitFor();
			await done.getByText("44 g", { exact: true }).waitFor();
			assert.equal(await other.isVisible(), false);
			assert.ok(await done.getByText("12 min", { exact: true }).isVisible());
			await reveal();
			await note.waitFor({ state: "hidden" });

			await done.getByRole("link", { name: "Vase, spiral mode" }).click();
			await page.waitForURL(`${url}/prints/history/archive-8`);
		});

		it("shares a print outcome between Done and chat without sending a message", async () => {
			await start("/prints");
			if (mobile) await page.locator(".column-picker button", { hasText: "Done" }).click();
			const card = page.getByRole("group", { name: "Print outcome" });
			const reveal = page.getByText("Record outcome", { exact: true });
			await reveal.waitFor();
			assert.equal(await card.isVisible(), false, "Finished rows hide their outcome controls until opened");
			if (mobile) await reveal.tap();
			else await reveal.press("Enter");
			const note = card.getByLabel("Outcome note");
			await card.getByText("Needs a change").click();
			await note.fill("Cable slips out");
			await fake("fail?path=outcomes");
			await card.getByText("Save outcome").click();
			await card.getByRole("alert").waitFor();
			assert.equal(await note.inputValue(), "Cable slips out");
			await card.getByText("Save outcome").click();
			await card.getByText("Cable slips out").waitFor();
			const saved = page.getByText("Outcome: Needs a change", { exact: true });
			await saved.click();
			await card.waitFor({ state: "hidden" });
			await saved.click();
			await card.getByText("Discuss").click();
			await page.waitForURL(`${url}/chats/7`);
			assert.match(await box.inputValue(), /Cable slips out/);
			await card.getByText("Edit").click();
			assert.equal(await note.inputValue(), "Cable slips out");
			await note.fill("Reduce the gap by 1 mm");
			await card.getByText("Save outcome").click();
			await card.getByText("Discuss").click();
			assert.match(await box.inputValue(), /cable-clip v1.*Needs a change.*Reduce the gap by 1 mm/);
			await card.getByText("Edit").click();
			await card.getByRole("button", { name: "Forget this outcome" }).click();
			await card.getByText("How did it turn out?").waitFor();
			assert.ok(!(await log()).includes("POST /api/messages"));
		});

		it("troubleshoots the exact failed print with or without photos, leaving the message for review", async () => {
			await start("/prints");
			if (mobile) await page.locator(".column-picker button", { hasText: "Done" }).click();
			await page.getByText("Record outcome", { exact: true }).click();
			const card = page.getByRole("group", { name: "Print outcome" });
			await card.getByText("Print failed").click();
			await card.getByLabel("Outcome note").fill("One corner lifted");
			await card.getByText("Save outcome").click();
			const [chooser] = await Promise.all([page.waitForEvent("filechooser"), card.getByText("With photo").click()]);
			await chooser.setFiles({ name: "corner.jpg", mimeType: "image/jpeg", buffer: Buffer.from(await (await fetch(`${url}/api/pictures/a`)).arrayBuffer()) });
			await page.waitForURL(`${url}/chats/7`);
			await page.getByText("corner.jpg").waitFor();
			assert.match(await box.inputValue(), /troubleshoot print job 40: cable-clip v1 on P1S.*One corner lifted/);
			await box.fill("It started on layer three.");
			await card.getByText("Troubleshoot").click();
			assert.match(await box.inputValue(), /^It started on layer three\.\n\nHelp me troubleshoot print job 40/);
			assert.equal(await page.locator(".attachments li").count(), 1);
			assert.ok(!(await log()).includes("POST /api/messages"));
		});

		it("shows planned pauses with what they are for on the approval card and the Printing page, and only a tap cancels or resumes one", async () => {
			const at = String.raw`\(about \d\d:\d\d(?: [AP]M)?\)`;
			await start();
			await fake("pauses");
			const card = page.getByRole("region", { name: /^Print Headphone hook/ });
			await card.getByText(new RegExp(`^Pauses at layer 42 ${at}: Load the white filament$`)).waitFor();
			// Nobody said what the second one is for.
			await card.getByText(new RegExp(`^Pauses at layer 70 ${at}$`)).waitFor();
			await card.scrollIntoViewIfNeeded();
			await shot("approval-pause");

			await page.goto(`${url}/prints`);
			const item = page.getByRole("region", { name: "Printing", exact: true }).locator(".item", { hasText: "Shelf bracket" });
			const scheduled = item.getByText(new RegExp(`^Pauses at layer 61 ${at}: Put the magnets in$`));
			await scheduled.waitFor();
			await page.waitForTimeout(600);
			await shot("scheduled-pause");
			await item.getByRole("button", { name: "Cancel the pause at layer 61" }).click();
			await scheduled.waitFor({ state: "detached" });
			assert.equal((await log()).filter((line) => line === "POST /api/queue/cancel-pause").length, 1);

			await fake("pauses?waiting");
			await page.reload();
			const waiting = item.getByText("Paused as planned. Put the magnets in, then Resume");
			await waiting.waitFor();
			await page.waitForTimeout(600);
			await shot("planned-pause");
			assert.ok(!(await log()).includes("POST /api/queue/resume"), "only the person resumes");
			await item.getByRole("button", { name: "Resume", exact: true }).click();
			await waiting.waitFor({ state: "detached" });
			assert.equal((await log()).filter((line) => line === "POST /api/queue/resume").length, 1);
		});

		it("shows when the agent plans to come back to the chat, and when it did", async () => {
			await start();
			await fake("wake");
			const note = "Look at the first layer of the shelf bracket through the camera, and say if a corner lifts";
			const planned = page.locator(".wake-up", { hasText: new RegExp(String.raw`^Comes back about \d\d:\d\d(?: [AP]M)?: ${note}$`) });
			await planned.waitFor();
			await planned.scrollIntoViewIfNeeded();
			await shot("wake-up-planned");
			await fake("wake?woke");
			const came = page.locator(".entry.event", { hasText: `Came back: ${note}` });
			await came.waitFor();
			await page.getByText("The front left corner has lifted a little.").scrollIntoViewIfNeeded();
			await shot("wake-up-came-back");
		});

		it("takes a print to the chat and says when the board can't be loaded", async () => {
			await start("/prints");
			await shot("prints");
			const queue = page.getByRole("region", { name: "Queue", exact: true });
			const review = queue.getByRole("button", { name: "Review print" });
			assert.equal(await review.count(), 1, "Only a print on hold can be reviewed");
			const [request] = await Promise.all([page.waitForRequest("**/api/queue/review"), review.click()]);
			assert.deepEqual(request.postDataJSON(), { queueItemId: 21 });
			assert.ok(!(await log()).includes("POST /api/decisions"));
			await queue.locator(".item", { hasText: "Drawer divider x4" }).getByLabel("Discuss in chat").click();
			await page.waitForURL(`${url}/`);
			assert.match(await box.inputValue(), /Drawer divider x4/);
			await fake("fail?path=board");
			await page.goto(`${url}/prints`);
			await page.getByText("Couldn’t load your prints.").waitFor();
			await page.getByText("Other finished prints (1)").click();
			await page.getByText("How did it turn out?").waitFor();
			await shot("board-error");
		});

		it("takes pasted and dropped files", async () => {
			await start();
			await box.evaluate((box) => {
				const data = new DataTransfer();
				data.items.add(new File(["x"], "pasted.stl"));
				box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
			});
			await page.getByText("pasted.stl").waitFor();
			const model = await dataTransfer("dropped.3mf");
			await page.dispatchEvent(".log", "dragenter", { dataTransfer: model });
			await page.waitForTimeout(100);
			await shot("drop");
			await page.dispatchEvent(".log", "drop", { dataTransfer: model });
			await page.getByText("dropped.3mf").waitFor();
			await page.dispatchEvent(".log", "drop", { dataTransfer: await dataTransfer("notes.txt") });
			await page.getByText("notes.txt").waitFor();
			await page.dispatchEvent(".log", "drop", { dataTransfer: await dataTransfer("unsupported.bin") });
			await page.getByText("Attach STL").waitFor();
		});

		it("keeps what the person measured on a part, and asks again for what can't be right", async () => {
			await start("/projects/plant");
			const open = page.getByRole("button", { name: "Sizes of Raspberry Pi Pico W" });
			assert.equal(await open.textContent(), "51 × 21 × 3.9 mm");
			await open.click();
			const dialog = page.getByRole("dialog", { name: "Raspberry Pi Pico W" });
			await dialog.getByRole("img", { name: /from above, 51 × 21 × 3.9 mm/ }).waitFor();
			// The port would end up above the board's top.
			await dialog.getByLabel("USB above the underside, measured in mm").fill("7");
			await dialog.getByRole("button", { name: "Save sizes" }).click();
			await dialog.getByRole("alert").filter({ hasText: "The middle of USB must lie on the left of the part." }).waitFor();
			await dialog.getByLabel("USB above the underside, measured in mm").fill("");
			await dialog.getByLabel("Height, measured in mm", { exact: true }).fill("4.2");
			await dialog.getByRole("button", { name: "Save sizes" }).click();
			await page.getByText("1 of 20 measured").waitFor();
			await page.getByRole("button", { name: "Edit Raspberry Pi Pico W" }).click();
			// The rest of the part is edited beside it, and takes nothing away.
			await page.getByLabel("Exact variant").fill("With headers");
			await page.getByRole("button", { name: "Save", exact: true }).click();
			await page.getByText("With headers").waitFor();
			await page.getByText("1 of 20 measured").waitFor();
		});

		it("places several of a part, each turned its own way, and checks every one of them", async () => {
			await start("/projects/lamp");
			const edit = page.getByRole("button", { name: "Edit ESP32-C3 board" });
			await edit.click();
			await page.getByLabel("Quantity").fill("3");
			await page.getByRole("button", { name: "Place another" }).click();
			const second = page.getByRole("group", { name: "Place 2" });
			// Far from the box, on its side.
			await second.getByLabel("X", { exact: true }).fill("200");
			await second.getByLabel("Y", { exact: true }).fill("0");
			await second.getByLabel("Facing up").selectOption({ label: "Its right side" });
			await second.getByLabel("Turned").selectOption({ label: "90° left" });
			await page.getByRole("button", { name: "Save", exact: true }).click();
			await page.getByRole("button", { name: /^Warnings/ }).click();
			await page.getByText("No. 1: Runs into the print.").waitFor();
			await page.getByText("No. 2: Enough room.").waitFor();
			await page.getByText("2 of 3 placed. The others aren’t checked.").waitFor();
			// Both go by one name beside the model.
			assert.equal(await page.locator(".reference-legend button", { hasText: "ESP32-C3 board" }).count(), 1);
			await edit.click();
			assert.equal(await second.getByLabel("Facing up").inputValue(), "right");
			assert.equal(await second.getByLabel("Turned").inputValue(), "90");
			await page.getByRole("button", { name: "Remove place 1" }).click();
			await page.getByRole("button", { name: "Save", exact: true }).click();
			await page.getByText("1 of 3 placed. The others aren’t checked.").waitFor();
		});

		it("checks each part only in the design it sits in, and asks for it where nobody said", async () => {
			await start("/projects/lamp");
			// The board has no room in the box. Placed before parts said in which design, it is checked in none.
			const [lamp] = (await (await page.request.get(new URL("/api/projects", page.url()).href)).json()) as Project[];
			const [board, strip, ...rest] = lamp!.parts;
			const { design: _design, ...unsaid } = board!.reference!;
			const above = { ...unsaid, z: 4, design: "cable-clip" };
			const parts = [{ ...board!, reference: unsaid }, { ...strip!, reference: above }, ...rest];
			const saved = await page.request.post(new URL("/api/projects", page.url()).href, { data: { ...lamp, parts } });
			assert.ok(saved.ok());
			await page.reload();
			await page.getByRole("button", { name: "Warnings (2)" }).click();
			await page.getByText("ESP32-C3 board isn’t checked. Edit it and choose the design it sits in.").waitFor();
			// Only the strip is in the clip, and the board where it would run into it isn't.
			const report = page.locator(".project-report");
			await report.getByText("Enough room.").waitFor();
			assert.deepEqual(await report.locator("strong").allInnerTexts(), ["LED strip"]);
			const designs = page.getByRole("group", { name: "Parts in" }).getByRole("button");
			assert.deepEqual(await designs.allInnerTexts(), ["Cable clip · v1"]);

			await page.getByRole("button", { name: "Edit ESP32-C3 board" }).click();
			const design = page.getByLabel("Sits in");
			assert.equal(await design.inputValue(), "");
			await page.getByRole("button", { name: "Save", exact: true }).click();
			assert.ok(await page.getByRole("dialog").isVisible());
			await design.selectOption({ label: "Cable box" });
			await page.getByRole("button", { name: "Save", exact: true }).click();
			// The design with the problem says so, also while another one shows.
			await designs.filter({ hasText: "Cable box · v1 (1)" }).waitFor();
			assert.deepEqual(await designs.allInnerTexts(), ["Cable box · v1 (1)", "Cable clip · v1"]);
			await report.getByText("Runs into the print.").waitFor();
			assert.deepEqual(await report.locator("strong").allInnerTexts(), ["ESP32-C3 board"]);
			// As far down as the page goes, where it would scroll if it got shorter while the model loads.
			await designs.nth(1).evaluate((tab) => tab.scrollIntoView({ block: "start" }));
			const top = (await designs.nth(1).boundingBox())!.y;
			await designs.nth(1).click();
			await report.getByText("Enough room.").waitFor();
			assert.deepEqual(await report.locator("strong").allInnerTexts(), ["LED strip"]);
			await page.locator(".project-scene canvas[data-imports]").waitFor();
			// The page stays where it was.
			assert.ok(Math.abs((await designs.nth(1).boundingBox())!.y - top) < 2);
		});

		// The page rules in docs/development.md, on every page and the menus and dialogs that open on them.
		it("follows the page rules on every page", async () => {
			await withoutSolidCraft();
			const wrong: string[] = [];
			for (const state of RULED) {
				const [where, ...presses] = state.replace(/^(empty|alone|offer|race):/, "").split("|");
				if (!mobile && presses.includes("Menu")) continue;
				await start(where, state.startsWith("empty:") ? "reset?empty" : "reset");
				if (state.startsWith("alone:")) {
					await fake("alone");
					await page.reload();
					await page.waitForTimeout(400);
				}
				if (/^(offer|race):/.test(state)) {
					await fake("ask?chat=5&tool=offer_race");
					const begin = page.getByRole("button", { name: "Start the race" });
					await begin.waitFor();
					if (state.startsWith("race:")) {
						await begin.click();
						await page.getByRole("region", { name: "Race: Headphone stand" }).waitFor();
						await fake("race?chat=5&to=over");
						await page.getByRole("button", { name: "Pick this one" }).waitFor();
					}
				}
				for (const name of presses) {
					if (name === "Menu") await openMenu(page);
					else
						await page
							.getByRole("button", { name, exact: true })
							.or(page.getByRole("link", { name, exact: true }))
							.filter({ visible: true })
							.first()
							.click();
					await page.waitForTimeout(400);
				}
				const broken = await page.evaluate(() => {
					const broken: string[] = [];
					const shown = (element: Element) => element.checkVisibility() && !element.closest("[inert]");
					const words = (element: Element) => element.textContent!.trim().replace(/\s+/g, " ");
					const dialogs = "[role=dialog], [role=alertdialog], dialog[open]";
					const main = document.querySelector("main")!;
					// One primary per screen: the page, or the dialog or menu open over it. Items in a list may each have the same one.
					const screen = [...document.querySelectorAll(dialogs)].filter(shown).at(-1) ?? main;
					const primaries = [...screen.querySelectorAll(".button.primary")].filter(
						(element) => shown(element) && (screen !== main || !element.closest(dialogs)),
					);
					if (new Set(primaries.map(words)).size > 1) broken.push(`primaries ${primaries.map(words).join(" | ")}`);
					// In a group, the primary or danger button comes first; in steps, the step forward comes last.
					for (const group of new Set([...document.querySelectorAll(".button:is(.primary, .danger)")].filter(shown).map((element) => element.parentElement!))) {
						const buttons = [...group.children].filter((element) => element.matches(".button, .text-button") && shown(element));
						const lead = buttons.filter((element) => element.matches(".button:is(.primary, .danger)"));
						if (lead.length > 1 || lead[0] !== (group.matches(".steps") ? buttons.at(-1) : buttons[0])) broken.push(`group ${buttons.map(words).join(" | ")}`);
					}
					// No group is crowded, also one that lint can't follow. A list of choices, which says so, may be as long as it needs.
					const choices = ".starters, .suggested-replies, .fit-choices, .fit-misses, .outcome-options, .send-popup";
					for (const group of new Set(
						[...document.querySelectorAll(".button, .text-button:not(summary)")].filter(shown).map((element) => element.parentElement!),
					)) {
						const buttons = [...group.children].filter((element) => element.matches(".button, .text-button:not(summary)") && shown(element));
						if (buttons.length > 2 && !group.matches(choices)) broken.push(`crowded ${group.className} ${buttons.map(words).join(" | ")}`);
					}
					// A page opens with its header: the way back, naming where it goes, then the page's one title.
					const bar = main.querySelector(":scope > .bar");
					if (!bar?.querySelector("h1")) broken.push("no header with a title");
					if ([...document.querySelectorAll("h1")].filter((h1) => h1.checkVisibility()).length !== 1) broken.push("not one h1");
					const back = bar?.querySelector(".back");
					if (back && (bar!.firstElementChild !== back || back.getAttribute("aria-label") === "Back")) broken.push(`back ${back.getAttribute("aria-label")}`);
					// A page with a way back also says what it belongs to.
					if (back && !bar!.querySelector(".crumbs a")) broken.push("no breadcrumb");
					// Headings go down one level at a time, outside dialogs, which have their own.
					let level = 0;
					for (const heading of main.querySelectorAll(":is(h1, h2, h3, h4)")) {
						if (!shown(heading) || heading.closest(dialogs)) continue;
						if (Number(heading.tagName[1]) > level + 1) broken.push(`${heading.tagName} ${words(heading)} after h${level}`);
						level = Number(heading.tagName[1]);
					}
					// An empty state offers at most one way on, and not the header's way back.
					for (const empty of [...document.querySelectorAll(".empty-library")].filter(shown)) {
						const actions = empty.querySelectorAll(".button, .text-button");
						if (actions.length > 1 || (back && [...actions].some((action) => action.getAttribute("href") === back.getAttribute("href"))))
							broken.push(`empty state ${words(empty)}`);
					}
					// An icon alone has a name, and every control is big enough for a finger.
					for (const element of document.querySelectorAll("button, a.button, .icon-button"))
						if (shown(element) && !words(element) && !element.getAttribute("aria-label")) broken.push(`unnamed ${element.className}`);
					for (const element of document.querySelectorAll("button, main a:not(:is(h2, h3) a), .side a, [role=dialog] a")) {
						const box = element.getBoundingClientRect();
						if (shown(element) && !element.closest(".prose") && (box.height < 43.5 || box.width < 43.5))
							broken.push(`small ${element.className || words(element)} ${Math.round(box.width)}x${Math.round(box.height)}`);
					}
					return broken;
				});
				wrong.push(...broken.map((problem) => `${state}: ${problem}`));
			}
			assert.deepEqual(wrong, []);
		});
	});
}

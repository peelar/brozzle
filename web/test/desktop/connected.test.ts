import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { _electron as electron, type Browser, type ElectronApplication, type Page } from "playwright";
import { close, open } from "../browser/fake-server.ts";
import { launch } from "../browser/launch.ts";

const root = join(import.meta.dirname, "../../..");
const desktop = join(root, "desktop");
const packaged = process.env.BROZZLE_DESKTOP_BINARY;
const design = "/designs/headphone-hook";
const save = (page: Page) => page.getByRole("button", { name: "Save", exact: true });
let profile: string;
let url: string;
let desktopApp: ElectronApplication;
let browser: Browser;
let app: Page;
let web: Page;

function launchDesktop(profile: string, address?: string) {
	return electron.launch({
		executablePath: packaged ?? (createRequire(join(desktop, "package.json"))("electron") as string),
		args: [...(packaged ? [] : [desktop]), `--user-data-dir=${profile}`, ...(address ? [`--studio=${address}`] : [])],
		env: { ...process.env, BROZZLE_STUDIO_URL: "" },
		chromiumSandbox: true,
		timeout: 30_000,
	});
}

before(async () => {
	profile = await mkdtemp(join(tmpdir(), "brozzle-electron-"));
	url = await open();
	desktopApp = await launchDesktop(profile, url);
	browser = await launch();
	app = await desktopApp.firstWindow();
	web = await browser.newPage();
});

after(async () => {
	try {
		await Promise.all([desktopApp?.close(), browser?.close()]);
	} finally {
		if (url) close();
		if (profile) await rm(profile, { recursive: true, force: true });
	}
});

async function saveVersion(page: Page, note: string, version: number) {
	await save(page).click();
	await page.getByLabel("What changed").fill(note);
	await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
	await page.waitForURL(`${url}${design}?v=${version}`);
}

it("checks a first-launch studio address, remembers it, and can open setup again", { timeout: 45_000 }, async () => {
	const cleanProfile = await mkdtemp(join(tmpdir(), "brozzle-first-launch-"));
	let instance: ElectronApplication | undefined;
	try {
		instance = await launchDesktop(cleanProfile);
		const setup = await instance.firstWindow();
		const address = setup.getByLabel("Studio address");
		assert.equal(await address.inputValue(), "http://localhost:8080");
		await address.fill("http://example.test");
		await setup.getByRole("button", { name: "Connect", exact: true }).click();
		await setup.getByRole("alert").getByText(/Use an HTTPS studio address/).waitFor();
		await address.fill(url);
		const opened = instance.waitForEvent("window");
		await setup.getByRole("button", { name: "Connect", exact: true }).click();
		const first = await opened;
		await first.waitForURL(`${url}/`);
		assert.equal(await first.evaluate(() => "studioSetup" in window), false);
		await instance.close();
		instance = await launchDesktop(cleanProfile);
		const reopened = await instance.firstWindow();
		await reopened.waitForURL(`${url}/`);
		const changed = instance.waitForEvent("window");
		await instance.evaluate(({ Menu, BrowserWindow }) => {
			const menu = Menu.getApplicationMenu()?.items.find(({ label }: { label: string }) => label === "Studio")?.submenu;
			const item = menu?.items.find(({ label }: { label: string }) => label === "Change Studio…");
			if (!item) throw new Error("Change Studio menu item is missing");
			item.click(item, BrowserWindow.getAllWindows()[0]!, {} as never);
		});
		const settings = await changed;
		assert.equal(await settings.getByLabel("Studio address").inputValue(), url);
		const next = new URL(url);
		next.hostname = "localhost";
		await settings.getByLabel("Studio address").fill(next.origin);
		const switched = instance.waitForEvent("window");
		await settings.getByRole("button", { name: "Connect", exact: true }).click();
		await (await switched).waitForURL(next.href);
	} finally {
		await instance?.close();
		await rm(cleanProfile, { recursive: true, force: true });
	}
});

it("keeps the renderer sandboxed and opens the studio file picker from the desktop menu", { timeout: 30_000 }, async () => {
	await app.waitForURL(`${url}/`);
	assert.deepEqual(await app.evaluate(() => [typeof window.require, typeof window.process]), ["undefined", "undefined"]);
	assert.equal(await app.evaluate(() => window.open("data:text/html,another-window") === null), true);
	await desktopApp.evaluate(({ Menu, BrowserWindow }) => {
		const menu = Menu.getApplicationMenu()?.items.find(({ label }: { label: string }) => label === "Studio")?.submenu;
		const item = menu?.items.find(({ label }: { label: string }) => label === "Open a Design…");
		if (!item) throw new Error("Open a Design menu item is missing");
		item.click(item, BrowserWindow.getAllWindows()[0]!, {} as never);
	});
	await app.waitForURL(`${url}/open`);
	const [chooser] = await Promise.all([app.waitForEvent("filechooser"), app.getByRole("button", { name: "Choose a file" }).click()]);
	await chooser.setFiles(join(root, "web/verify/fixtures/plate.json"));
	await app.getByLabel("span", { exact: true }).waitFor();
});

it("streams a desktop task to the web and shows the same held job and print history", { timeout: 30_000 }, async () => {
	await Promise.all([app.goto(`${url}/`), web.goto(`${url}/`)]);
	await web.locator(".chat-link").first().waitFor();
	await app.getByLabel("Message", { exact: true }).fill("Design a cable hook and print it");
	await app.locator(".send").click();
	await app.waitForURL(/\/chats\/\d+$/);
	const path = new URL(app.url()).pathname;
	await web.locator(`.chat-link[href="${path}"]`).click();
	await web.locator(".entry.user").getByText("Design a cable hook and print it", { exact: true }).waitFor();
	const held = (page: Page) => page.getByRole("region", { name: "Print cable-hook_v1.gcode.3mf" });
	await Promise.all([held(app).waitFor(), held(web).waitFor()]);

	for (const page of [app, web]) {
		await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Prints" }).click();
		await page.getByRole("heading", { name: "Cable clip", exact: true }).waitFor();
	}
	const requests: string[] = await (await fetch(`${url}/fake/log`)).json();
	assert.equal(requests.filter((request) => request === "POST /api/messages").length, 1);
	assert.ok(!requests.includes("POST /api/decisions"));
});

it("publishes edits from either client to the other without a reload", { timeout: 30_000 }, async () => {
	await Promise.all([app.goto(`${url}${design}/adjust?v=3`), web.goto(`${url}${design}`)]);
	await web.getByRole("heading", { name: "v3", exact: true }).waitFor();
	await app.getByRole("button", { name: "More span" }).click();
	await saveVersion(app, "Widened on desktop", 4);
	await web.getByRole("heading", { name: "v4", exact: true }).waitFor();
	await app.goto(`${url}${design}`);
	await app.getByRole("heading", { name: "v4", exact: true }).waitFor();
	await web.getByRole("link", { name: "Adjust" }).click();
	await web.getByRole("button", { name: "More span" }).click();
	await saveVersion(web, "Widened on web", 5);
	await app.getByRole("heading", { name: "v5", exact: true }).waitFor();
	await app.getByText("Widened on web", { exact: true }).first().waitFor();
});

it("saves full SolidCraft edits to the studio from both clients", {
	timeout: 90_000,
	skip: !existsSync(join(root, "engines/solidcraft/pin.json")) && "SolidCraft isn't installed",
}, async () => {
	await fetch(`${url}/fake/reset`);
	let version = 3;
	for (const page of [app, web]) {
		const other = page === app ? web : app;
		await Promise.all([page.goto(`${url}${design}/editor?v=${version}`), other.goto(`${url}${design}`)]);
		await other.getByRole("heading", { name: `v${version}`, exact: true }).waitFor();
		await save(page).and(page.locator(":enabled")).waitFor({ timeout: 35_000 });
		const expression = `${44 + version} mm`;
		await page.evaluate(async (expression) => {
			const frame = document.querySelector("iframe")?.contentWindow as (Window & {
				solidcraft: { execute: (method: string, args: object) => Promise<unknown> };
			}) | null;
			if (!frame) throw new Error("SolidCraft frame is missing");
			await frame.solidcraft.execute("parameters.change", { name: "span", expression });
		}, expression);
		const note = `SolidCraft edit from ${page === app ? "desktop" : "web"}`;
		await saveVersion(page, note, ++version);
		await other.getByRole("heading", { name: `v${version}`, exact: true }).waitFor();
		const source = await (await fetch(`${url}/api/designs/headphone-hook/${version}/model.json`)).json() as { params: { name: string; expr: string }[] };
		assert.equal(source.params.find(({ name }) => name === "span")?.expr, expression);
	}
});

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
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

async function changeStudio(instance: ElectronApplication) {
	const changed = instance.waitForEvent("window");
	await instance.evaluate(({ Menu, BrowserWindow }) => {
		const menu = Menu.getApplicationMenu()?.items.find(({ label }: { label: string }) => label === "Studio")?.submenu;
		const item = menu?.items.find(({ label }: { label: string }) => label === "Change Studio…");
		if (!item) throw new Error("Change Studio menu item is missing");
		item.click(item, BrowserWindow.getAllWindows()[0]!, {} as never);
	});
	return changed;
}

it("starts locally, shares a saved design with the browser and recovers when its port is busy", { timeout: 120_000 }, async () => {
	const clean = await mkdtemp(join(tmpdir(), "brozzle-local-"));
	const occupied = createServer((_, response) => response.writeHead(500).end());
	let instance: ElectronApplication | undefined;
	const tab = await browser.newPage();
	try {
		instance = await launchDesktop(clean);
		const warnings = () =>
			instance!.evaluate(({ dialog }) => {
				const shown = ((globalThis as { warnings?: string[] }).warnings ??= []);
				dialog.showMessageBox = async (...args: unknown[]) => {
					shown.push((args.at(-1) as { message: string }).message);
					return { response: 0, checkboxChecked: false };
				};
				return shown;
			});
		await warnings();
		// The first time, the person chooses where the studio runs.
		const started = instance.waitForEvent("window");
		await (await instance.firstWindow()).getByRole("button", { name: "Use this Mac" }).click();
		const first = await started;
		const setupChat = first.getByRole("link", { name: "Set up built-in chat" });
		await setupChat.waitFor();
		await first.getByRole("button", { name: "Use my own agent (MCP)" }).waitFor();
		assert.deepEqual(await warnings(), []);
		const origin = new URL(first.url()).origin;
		assert.equal(new URL(origin).hostname, "127.0.0.1");
		assert.equal(await first.locator(".shell").count(), 0);
		assert.equal((await fetch(origin + "/api/messages", { method: "POST", headers: { origin: "https://example.test" } })).status, 403);
		await setupChat.click();
		await first.getByRole("link", { name: "Designs", exact: true }).click();
		await first.getByRole("button", { name: "New design", exact: true }).click();
		await first.getByRole("link", { name: "Open a file", exact: true }).click();
		const [picker] = await Promise.all([first.waitForEvent("filechooser"), first.getByText("Choose a file").click()]);
		await picker.setFiles(join(root, "web/verify/fixtures/plate.json"));
		await first.getByLabel("More span").click();
		await save(first).and(first.locator(":enabled")).click();
		await first.getByLabel("Name", { exact: true }).fill("Studio sample");
		await first.locator(".popup").getByRole("button", { name: "Save", exact: true }).click();
		await first.waitForURL(/designs\/.*v=1/);
		await tab.goto(origin + "/designs");
		await tab.getByRole("heading", { name: "Connect this browser" }).waitFor();
		const asked = await instance.evaluate(async ({ Menu, BrowserWindow, shell }) => {
			const opened = new Promise<string>((resolve) => {
				shell.openExternal = async (address: string) => resolve(address);
			});
			const menu = Menu.getApplicationMenu()?.items.find(({ label }: { label: string }) => label === "Studio")?.submenu;
			const item = menu?.items.find(({ label }: { label: string }) => label === "Open Page in Browser");
			item!.click(item, BrowserWindow.getAllWindows()[0]!, {} as never);
			return opened;
		});
		await tab.goto(asked);
		await tab.waitForURL(/designs\/.*v=1/);
		await tab.goto(origin + "/designs");
		await tab.getByText("Studio sample", { exact: true }).waitFor();
		await instance.close();
		instance = undefined;
		await assert.rejects(fetch(origin + "/api/health"));
		await new Promise<void>((resolve, reject) => occupied.once("error", reject).listen(Number(new URL(origin).port), "127.0.0.1", resolve));
		instance = await launchDesktop(clean);
		const reopened = await instance.firstWindow();
		await reopened.getByRole("heading", { name: "Built-in chat needs an AI provider" }).waitFor();
		assert.equal(await reopened.locator(".onboarding").count(), 0);
		assert.notEqual(new URL(reopened.url()).origin, origin);
		await reopened.goto(new URL("/designs", reopened.url()).href);
		await reopened.getByText("Studio sample", { exact: true }).waitFor();
	} finally {
		occupied.close();
		await tab.close();
		await instance?.close();
		await rm(clean, { recursive: true, force: true });
	}
});

it("remembers a remote address and can switch back to this Mac", { timeout: 90_000 }, async () => {
	const cleanProfile = await mkdtemp(join(tmpdir(), "brozzle-first-launch-"));
	let instance: ElectronApplication | undefined;
	try {
		instance = await launchDesktop(cleanProfile);
		const setup = await instance.firstWindow();
		const address = setup.getByLabel("Studio address");
		await address.fill("http://example.test");
		await setup.getByRole("button", { name: "Connect", exact: true }).click();
		await setup
			.getByRole("alert")
			.getByText(/Enter the studio’s HTTPS address/)
			.waitFor();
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
		const settings = await changeStudio(instance);
		assert.equal(await settings.getByLabel("Studio address").inputValue(), url);
		const switched = instance.waitForEvent("window");
		await settings.getByRole("button", { name: "Use this Mac" }).click();
		await (await switched).getByRole("heading", { name: "Welcome to Brozzle" }).waitFor();
		await instance.close();
		instance = await launchDesktop(cleanProfile);
		await (await instance.firstWindow()).getByRole("heading", { name: "Welcome to Brozzle" }).waitFor();
	} finally {
		await instance?.close();
		await rm(cleanProfile, { recursive: true, force: true });
	}
});

it("shows a staged version in the sidebar without giving web pages an update API", async () => {
	await app.waitForURL(`${url}/`);
	await app.locator(".rail").waitFor();
	const check = await desktopApp.evaluate(({ Menu, BrowserWindow }) => {
		const menu = Menu.getApplicationMenu()?.items[0]?.submenu;
		BrowserWindow.getAllWindows()[0]!.webContents.send("updates:ready", "2.3.4");
		return menu?.items.some(({ label }: { label: string }) => label === "Check for Updates…");
	});
	assert.ok(check);
	const button = app.getByRole("button", { name: "Restart for v2.3.4" });
	await button.waitFor();
	assert.equal(await app.evaluate(() => "ipcRenderer" in window || "studioSetup" in window), false);
	await desktopApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send("updates:ready", ""));
	await button.waitFor({ state: "detached" });
});

it(
	"dictates on this Mac with Cohere without fetching Whisper",
	{
		timeout: 90_000,
		skip:
			process.platform !== "darwin" ||
			process.arch !== "arm64" ||
			!existsSync(join(homedir(), "Library/Caches/Brozzle/cohere-transcribe-2.0-Q8_0.gguf")) ||
			(!packaged && !existsSync(join(desktop, "dist/speech/cohere"))),
	},
	async () => {
		await app.goto(url);
		const speech = join(profile, "speech.wav");
		execFileSync("say", ["-v", "Samantha", "-o", speech, "--data-format=LEI16@16000", "Please design a small box for my desk."]);
		const requests: string[] = [];
		const record = (request: import("playwright").Request) => requests.push(request.url());
		app.on("request", record);
		try {
			await app.evaluate((wav) => {
				const getUserMedia = async () => {
					const audio = new AudioContext();
					const output = audio.createMediaStreamDestination();
					const source = audio.createBufferSource();
					source.buffer = await audio.decodeAudioData(Uint8Array.from(atob(wav), (c) => c.charCodeAt(0)).buffer);
					source.connect(output);
					source.onended = () => (document.body.dataset.spoken = "yes");
					source.start(audio.currentTime + 0.25);
					return output.stream;
				};
				Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia } });
			}, readFileSync(speech).toString("base64"));
			assert.equal(await app.evaluate(() => typeof window.brozzleSpeech?.transcribe), "function");
			assert.equal(await app.evaluate(() => window.brozzleSpeech!.transcribe(new ArrayBuffer(3))), null);
			await app.getByRole("button", { name: "Dictate" }).click();
			await app.waitForFunction(() => document.body.dataset.spoken);
			await app.waitForTimeout(250);
			await app.getByRole("button", { name: "Done", exact: true }).click();
			await app.waitForFunction(() => document.querySelector("textarea"), undefined, { timeout: 45_000 });
			assert.match(await app.getByLabel("Message", { exact: true }).inputValue(), /small box for my desk/i);
			assert.ok(!requests.some((url) => url.includes("speech.worker") || url.includes("/engines/speech/")));
			assert.equal(
				await app.evaluate(() => {
					const pending = window.brozzleSpeech!.transcribe(new Float32Array(16000).buffer);
					window.brozzleSpeech!.cancel();
					return pending;
				}),
				null,
			);
			await writeFile(join(profile, "use-whisper"), "");
			await app.getByLabel("Message", { exact: true }).fill("");
			await app.evaluate(() => delete document.body.dataset.spoken);
			await app.getByRole("button", { name: "Dictate" }).click();
			await app.waitForFunction(() => document.body.dataset.spoken);
			await app.waitForTimeout(250);
			await app.getByRole("button", { name: "Done", exact: true }).click();
			await app.waitForFunction(() => document.querySelector("textarea"), undefined, { timeout: 45_000 });
			assert.match(await app.getByLabel("Message", { exact: true }).inputValue(), /box/i);
			assert.ok(requests.some((url) => url.includes("speech.worker")));
		} finally {
			app.off("request", record);
			await app.goto(url);
		}
	},
);

it("navigates the studio's history only while its window is focused", async () => {
	const views = app.getByRole("navigation", { name: "Views" });
	await views.getByRole("link", { name: "Designs" }).click();
	await app.waitForURL(`${url}/designs`);
	await views.getByRole("link", { name: "Printing" }).click();
	await app.waitForURL(`${url}/prints`);
	const history = async (page: Page, label: "Back" | "Forward") => {
		const window = await desktopApp.browserWindow(page);
		const id = await window.evaluate((win) => {
			win.focus();
			return win.id;
		});
		await desktopApp.evaluate(
			({ Menu, BrowserWindow }, { id, label }) => {
				const focused = BrowserWindow.getFocusedWindow();
				if (focused?.id !== id) throw new Error("The requested window did not take focus");
				const menu = Menu.getApplicationMenu()?.items.find(({ label }) => label === "History")?.submenu;
				const item = menu?.items.find((item) => item.label === label);
				if (!item) throw new Error(`${label} menu item is missing`);
				item.click(item, focused, {} as never);
			},
			{ id, label },
		);
	};
	try {
		await history(app, "Back");
		await app.waitForURL(`${url}/designs`);
		const setup = await changeStudio(desktopApp);
		try {
			await setup.getByLabel("Studio address").waitFor();
			await history(setup, "Back");
			assert.equal(app.url(), `${url}/designs`);
		} finally {
			await setup.close();
		}
		await history(app, "Forward");
		await app.waitForURL(`${url}/prints`);
	} finally {
		await app.goto(url);
	}
});

it("keeps the renderer sandboxed and opens the studio file picker from the desktop menu", { timeout: 30_000 }, async () => {
	await app.waitForURL(`${url}/`);
	assert.deepEqual(await app.evaluate(() => [typeof window.require, typeof window.process]), ["undefined", "undefined"]);
	assert.equal(await app.evaluate(() => window.open("data:text/html,another-window") === null), true);
	// The studio keeps its own links in the page, so a new window, even for one of its pages, is only offered to the browser.
	await desktopApp.evaluate(({ dialog }) => {
		const shown: unknown = Reflect.get(dialog, "showMessageBox");
		(globalThis as { offered?: unknown }).offered = shown;
		dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as never;
	});
	await app.evaluate((address) => void window.open(address, "_blank", "noopener"), `${url}${design}`);
	await app.waitForTimeout(500);
	assert.equal(desktopApp.windows().length, 1);
	await desktopApp.evaluate(({ dialog }) => void (dialog.showMessageBox = (globalThis as { offered?: never }).offered!));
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
		await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Printing" }).click();
		await page.waitForURL(`${url}/prints`);
		await page.getByRole("heading", { name: "Cable clip", exact: true }).waitFor();
	}
	const requests: string[] = await (await fetch(`${url}/fake/log`)).json();
	assert.equal(requests.filter((request) => request === "POST /api/messages").length, 1);
	assert.ok(!requests.includes("POST /api/decisions"));
});

it("publishes edits from either client to the other without a reload", { timeout: 30_000 }, async () => {
	await Promise.all([app.goto(`${url}${design}/adjust?v=3`), web.goto(`${url}${design}`)]);
	await web.getByRole("button", { name: "Design version v3", exact: true }).waitFor();
	await app.getByRole("button", { name: "More span" }).click();
	await saveVersion(app, "Widened on desktop", 4);
	await web.getByRole("button", { name: "Design version v4", exact: true }).waitFor();
	await app.goto(`${url}${design}`);
	await app.getByRole("button", { name: "Design version v4", exact: true }).waitFor();
	await web.getByRole("link", { name: "Adjust" }).click();
	await web.getByRole("button", { name: "More span" }).click();
	await saveVersion(web, "Widened on web", 5);
	await app.getByRole("button", { name: "Design version v5", exact: true }).waitFor();
	await app.getByText("Widened on web", { exact: true }).first().waitFor();
});

it(
	"saves full SolidCraft edits to the studio from both clients",
	{
		timeout: 90_000,
		skip: !existsSync(join(root, "engines/solidcraft/pin.json")) && "SolidCraft isn't installed",
	},
	async () => {
		await fetch(`${url}/fake/reset`);
		let version = 3;
		for (const page of [app, web]) {
			const other = page === app ? web : app;
			await Promise.all([page.goto(`${url}${design}/editor?v=${version}`), other.goto(`${url}${design}`)]);
			await other.getByRole("button", { name: `Design version v${version}`, exact: true }).waitFor();
			await save(page).and(page.locator(":enabled")).waitFor({ timeout: 35_000 });
			const expression = `${44 + version} mm`;
			await page.evaluate(async (expression) => {
				const frame = document.querySelector("iframe")?.contentWindow as
					| (Window & {
							solidcraft: { execute: (method: string, args: object) => Promise<unknown> };
					  })
					| null;
				if (!frame) throw new Error("SolidCraft frame is missing");
				await frame.solidcraft.execute("parameters.change", { name: "span", expression });
			}, expression);
			const note = `SolidCraft edit from ${page === app ? "desktop" : "web"}`;
			await saveVersion(page, note, ++version);
			await other.getByRole("button", { name: `Design version v${version}`, exact: true }).waitFor();
			const source = (await (await fetch(`${url}/api/designs/headphone-hook/${version}/model.json`)).json()) as { params: { name: string; expr: string }[] };
			assert.equal(source.params.find(({ name }) => name === "span")?.expr, expression);
		}
	},
);

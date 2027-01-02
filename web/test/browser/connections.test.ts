// The first run and the connections, from nothing set up to a printer that comes back. Screenshots go to web/screenshots.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { type Browser, type Page } from "playwright";
import { close, open } from "./fake-server.ts";
import { ELSEWHERE, isWebkit, launch, openMenu, reportPicker, without } from "./launch.ts";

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

const fake = async <T = unknown>(path: string): Promise<T> => (await fetch(`${url}/fake/${path}`)).json() as Promise<T>;
const account = (is: {
	signedIn: boolean;
	email?: string;
	legacy?: boolean;
	link?: string;
	error?: string;
	api?: { baseUrl: string; modelId: string };
	apiConnected?: boolean;
}) =>
	fake(
		`account?is=${encodeURIComponent(
			JSON.stringify({
				signedIn: is.signedIn,
				providers: [
					{
						id: "chatgpt",
						name: "ChatGPT",
						auth: "oauth",
						connected: is.signedIn && !is.apiConnected,
						...(is.email && { email: is.email }),
						...(is.legacy && { legacy: is.legacy }),
						...(is.link && { link: is.link }),
						...(is.error && { error: is.error }),
					},
					{
						id: "openai-api",
						name: "OpenAI API",
						auth: "api-key",
						connected: !!is.apiConnected,
						api: is.api ?? { baseUrl: "https://api.openai.com/v1", modelId: "gpt-4.1" },
					},
				],
			}),
		)}`,
	);
const connection = (is: object) => fake(`connection?is=${encodeURIComponent(JSON.stringify(is))}`);
const willFind = (is: object) => fake(`connection?next&is=${encodeURIComponent(JSON.stringify(is))}`);
const posts = async () => (await fake<string[]>("log")).filter((line) => line.startsWith("POST "));
const WORKSHOP = { id: 1, name: "Workshop", model: "P1S", state: "ready" };
const ready = { step: "ready", printers: [WORKSHOP], slicer: true };

for (const [label, viewport, mobile] of [
	["phone", { width: 390, height: 844 }, true],
	["desktop", { width: 1440, height: 900 }, false],
] as const) {
	describe(label, () => {
		let page: Page;
		let crashes: string[];
		beforeEach(async () => {
			const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: mobile ? 2 : 1 });
			page = await context.newPage();
			await reportPicker(page);
			page.setDefaultTimeout(5_000);
			crashes = [];
			page.on("pageerror", ({ message }) => crashes.push(message));
			await context.route(/^https:\/\/claude\./, (route) => route.fulfill({ contentType: "text/html", body: "<h1>Claude</h1>" }));
			await fake("reset?empty=1");
		});
		afterEach(async () => {
			await page.context().close();
			assert.deepEqual(crashes, []);
		});
		const shot = async (name: string) => {
			await page.waitForTimeout(450);
			// A phone zooms out to fit what is too wide, so the window says nothing.
			const overflow = (await page.evaluate(() => document.documentElement.scrollWidth)) - page.viewportSize()!.width;
			assert.ok(overflow <= 0, `the page is ${overflow} px too wide`);
			await page.screenshot({ path: join(SHOTS, `${label}-${name}.png`) });
		};
		const button = (name: string) => page.getByRole("button", { name, exact: true });
		const link = (name: string) => page.getByRole("link", { name, exact: true });
		const modelPicker = (name: "Default" | "Fallback") => button(name);
		const modelSearch = () => page.getByRole("combobox", { name: "Search models", exact: true });
		const modelOption = (key: string) => page.getByRole("option").and(page.locator(`[data-model="${key}"]`));
		const modelKeys = () =>
			page
				.getByRole("listbox", { name: "Models", exact: true })
				.getByRole("option")
				.evaluateAll((options) => options.map((option) => (option as HTMLElement).dataset.model));
		const pickModel = async (name: "Default" | "Fallback", key: string) => {
			await modelPicker(name).click();
			await modelOption(key).click();
			await modelSearch().waitFor({ state: "hidden" });
		};
		const openPrinter = async () => {
			if (mobile) await openMenu(page);
			await link("Settings").click();
			await page.waitForURL("**/agents");
			await page.locator(".menu").waitFor({ state: "detached" });
			await page
				.getByRole("heading", { level: 2, name: /ChatGPT|OpenAI API/ })
				.first()
				.waitFor();
			await link("Printer").click();
			await page.waitForURL("**/printer");
		};
		const printers = () => page.getByRole("region", { name: "Printers" });
		const message = () => page.getByLabel("Message", { exact: true });
		const primaries = () => page.locator(".log .primary:visible, .onboarding .primary:visible").allTextContents();

		it("connects Claude Code without leaving the browser and offers it only for conversation", async () => {
			await fake("models?claude");
			await fake("fail?path=claude");
			await page.goto(`${url}/agents?workspace`);
			const row = page.locator("#provider-claude-code");
			await row.waitFor();
			assert.ok(!(await posts()).includes("POST /api/claude-code"));
			await row.click();
			await button("Install Claude Code").waitFor();
			await shot("claude-install");
			assert.equal((await posts()).filter((line) => line === "POST /api/claude-code").length, 1, "nothing installs before it is asked to");
			await button("Install Claude Code").click();
			await page.getByText("Installing Claude Code… 40%").waitFor();
			await shot("claude-installing");
			await link("Open Claude").waitFor();
			const panel = page.getByRole("region", { name: /Claude Code/ });
			assert.equal(await panel.locator("input").count(), 0, "one step at a time");
			assert.equal(await panel.getByText("docker exec -it brozzle claude auth login").isVisible(), false);
			await row.getByText("Finish sign-in").waitFor();
			await shot("claude-open");

			// Claude opens in its own tab, and this one waits for the code.
			const openClaude = async (name: string) => {
				const tab = page.waitForEvent("popup");
				await link(name).click();
				const popup = await tab;
				await popup.close();
			};
			await openClaude("Open Claude");
			const code = panel.getByLabel("Code from Claude");
			await code.waitFor();
			await shot("claude-code");
			await code.fill("good");
			await button("Connect").click();
			await panel.getByText(/isn’t the whole code/).waitFor();
			assert.equal(await code.inputValue(), "");
			await code.fill("old#code");
			await button("Connect").click();
			await panel.getByText(/didn’t accept that code/).waitFor();
			await link("Open Claude").waitFor();
			assert.equal(await link("Open Claude").getAttribute("href"), "https://claude.ai/attempt-2", "a refused code gets a new link");
			await shot("claude-refused");

			// A phone may drop the page while Claude is open.
			await page.reload();
			await code.waitFor();
			await button("Cancel").click();
			await button("Sign in to Claude").waitFor();
			await row.getByText("Connect", { exact: true }).waitFor();
			await panel.getByText("Other ways to sign in").click();
			await panel.getByText("docker exec -it brozzle claude auth login", { exact: true }).waitFor();
			await shot("claude-other-ways");
			const other = page.waitForRequest((request) => request.url().endsWith("/api/claude-code") && request.postDataJSON().action === "login");
			await button("Anthropic Console").click();
			assert.equal((await other).postDataJSON().method, "console");
			await link("Open Claude").waitFor();
			assert.equal(await link("Open Claude").getAttribute("href"), "https://claude.ai/attempt-3", "cancelling starts a new sign-in");
			await openClaude("Open Claude");
			await code.fill("good#code");
			await code.press("Enter");
			await page.getByText("Claude Code connected").first().waitFor();
			await row.getByText("Connected").waitFor();
			const chat = modelPicker("Default");
			await chat.click();
			await modelSearch().waitFor();
			assert.deepEqual(
				(await modelKeys()).filter((key) => key?.startsWith("claude-code/")),
				["claude-code/fable", "claude-code/opus", "claude-code/sonnet", "claude-code/haiku"],
			);
			await modelOption("claude-code/opus").click();
			await modelSearch().waitFor({ state: "hidden" });
			await modelPicker("Fallback").click();
			await modelSearch().waitFor();
			assert.equal(
				(await modelKeys()).some((key) => key?.startsWith("claude-code/")),
				false,
			);
			await modelOption("chatgpt/gpt-5.6-sol").waitFor();
			await modelSearch().press("Escape");
			await modelSearch().waitFor({ state: "hidden" });
			await button("Save").click();
			await page.getByText("Saved.").waitFor();
			await page.reload();
			await chat.getByText("Opus 5.6", { exact: true }).waitFor();
			await row.click();
			await button("Disconnect").click();
			await row.getByText("Connect", { exact: true }).waitFor();
			assert.equal(await row.getAttribute("aria-expanded"), "false");
			await chat.getByText("GPT-6.3 Astra", { exact: true }).waitFor();
			await chat.click();
			await modelSearch().waitFor();
			assert.equal(
				(await modelKeys()).some((key) => key?.startsWith("claude-code/")),
				false,
			);
			await modelSearch().press("Escape");
			await modelSearch().waitFor({ state: "hidden" });
			await row.click();
			await panel.getByText("This studio is signed in to Claude Code.").waitFor();
			await shot("claude-ready");
			assert.equal(await row.getByText("Connected").count(), 0, "looking at it again doesn't undo Disconnect");
			await panel.getByRole("button", { name: "Connect", exact: true }).click();
			await row.getByText("Connected").waitFor();
		});

		it("finishes the Claude Code sign-in by itself on the studio’s own computer, and starts over when it ends", async () => {
			await fake("models?claude");
			await fake("claude?here");
			await fake("fail?path=claude-login");
			await page.goto(`${url}/agents?workspace`);
			const row = page.locator("#provider-claude-code");
			await row.click();
			const panel = page.getByRole("region", { name: /Claude Code/ });
			const open = async () => {
				const tab = page.waitForEvent("popup");
				await link("Open Claude").click();
				await (await tab).close();
			};
			assert.equal(await link("Open Claude").getAttribute("href"), "https://claude.com/here");
			await open();
			await panel.getByText("Waiting for Claude…").waitFor();
			await shot("claude-waiting");
			await button("Use a code instead").click();
			assert.equal(await link("Open Claude").getAttribute("href"), "https://claude.ai/attempt-1");
			await open();
			await panel.getByLabel("Code from Claude").fill("old#code");
			await button("Connect").click();
			await panel.getByText(/didn’t accept that code/).waitFor();
			assert.equal(await link("Open Claude").getAttribute("href"), "https://claude.ai/attempt-2", "the next try takes a code too");
			await open();
			await panel.getByLabel("Code from Claude").waitFor();
			await fake("claude?ended");
			await panel.getByText("The sign-in timed out.").waitFor();
			await shot("claude-ended");
			await button("Sign in to Claude").click();
			await open();
			await fake("claude?done");
			await row.getByText("Connected").waitFor();
		});

		it("uses Claude Code alone for chat without an empty fallback picker", async () => {
			await fake("models?claude&only");
			await page.goto(`${url}/agents?workspace`);
			const row = page.locator("#provider-claude-code");
			await row.click();
			await page
				.getByRole("region", { name: /Claude Code/ })
				.getByRole("button", { name: "Connect", exact: true })
				.click();
			await row.getByText("Connected").waitFor();
			await modelPicker("Default").getByText("Sonnet 5.6", { exact: true }).waitFor();
			assert.equal(await page.locator('[name="chat-effort"]').inputValue(), "medium");
			assert.equal(await modelPicker("Fallback").count(), 0);
			await pickModel("Default", "claude-code/opus");
			await button("Save").click();
			await page.getByText("Saved.").waitFor();
			await page.goto(url);
			await page.getByRole("button", { name: /Model: Opus 5\.6/ }).click();
			const picker = page.locator("#agent-menu");
			await picker.getByText("Sonnet 5.6").waitFor();
			await picker.getByText("Fable 5.2").waitFor();
			if (process.env.PROOF) await page.screenshot({ path: `${process.env.PROOF}/picker-${mobile ? "phone" : "desktop"}.png` });
			await modelOption("claude-code/haiku").click();
			await message().fill("Design a headphone hook");
			await button("Send").click();
			await page.waitForURL("**/chats/**");
			const agent = (await fake<string[]>("log")).find((line) => line.startsWith("agent "));
			assert.deepEqual(JSON.parse(agent!.slice(6)), { provider: "claude-code", model: "haiku" });
			assert.equal(page.context().pages().length, 1);
		});

		it("puts recommendations first and searches every offered route in Settings and chat", async () => {
			await fake("models?both");
			const legacy = { provider: "chatgpt", model: "gpt-5.6-sol", effort: "medium" };
			assert.ok((await page.request.post(`${url}/api/chat-model`, { data: { chat: legacy } })).ok());
			const settings = `${url}/agents?workspace`;
			await page.goto(settings);
			const chat = modelPicker("Default");
			const fallback = modelPicker("Fallback");
			await chat.getByText("GPT-5.6 Sol", { exact: true }).waitFor();
			await fallback.getByText("None", { exact: true }).waitFor();
			const recommended = ["chatgpt/gpt-6.3-astra", "chatgpt/gpt-6.2-sol", "chatgpt/gpt-6-luna", "openai-api/gpt-6-luna"];
			for (const picker of [chat, fallback]) {
				await picker.click();
				await modelSearch().waitFor();
				assert.deepEqual((await modelKeys()).slice(0, recommended.length), recommended);
				await modelOption("chatgpt/gpt-6.3-astra")
					.getByText(/For complex designs/)
					.waitFor();
				await modelOption("chatgpt/gpt-6-luna")
					.getByText(/ChatGPT.*For simple designs/)
					.waitFor();
				await modelOption("openai-api/gpt-6-luna")
					.getByText(/OpenAI API.*Good value/)
					.waitFor();
				assert.ok((await modelKeys()).includes(legacy.provider + "/" + legacy.model));
				await modelSearch().press("Escape");
				await modelSearch().waitFor({ state: "hidden" });
			}
			await fallback.click();
			await modelSearch().fill("gpt-6.1-terra");
			await modelOption("chatgpt/gpt-6.1-terra").waitFor();
			assert.deepEqual(await modelKeys(), ["chatgpt/gpt-6.1-terra"]);
			await shot("settings-model-search");
			await modelSearch().press("Enter");
			await fallback.getByText("GPT-6.1 Terra", { exact: true }).waitFor();
			await page.locator('[name="fallback-effort"]').selectOption("high");
			const save = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/chat-model"));
			await button("Save").click();
			assert.deepEqual((await save).postDataJSON(), { fallback: { provider: "chatgpt", model: "gpt-6.1-terra", effort: "high" } });
			await page.getByRole("status").filter({ hasText: "Saved." }).waitFor();
			await page.reload();
			await chat.getByText("GPT-5.6 Sol", { exact: true }).waitFor();
			assert.equal(await page.locator('[name="chat-effort"]').inputValue(), "medium");
			await fallback.getByText("GPT-6.1 Terra", { exact: true }).waitFor();
			assert.equal(await page.locator('[name="fallback-effort"]').inputValue(), "high");

			await page.goto(url);
			const trigger = page.locator("#agent-choice");
			await page.getByRole("button", { name: /Model: GPT-5.6 Sol, effort Medium/i }).waitFor();
			await trigger.click();
			await modelSearch().waitFor();
			assert.deepEqual((await modelKeys()).slice(0, recommended.length), recommended);
			await modelOption("chatgpt/gpt-5.6-sol")
				.and(page.getByRole("option", { selected: true }))
				.waitFor();
			await modelSearch().fill("6.2 Astra");
			await modelOption("chatgpt/gpt-6.2-astra").waitFor();
			assert.deepEqual(await modelKeys(), ["chatgpt/gpt-6.2-astra"]);
			await shot("chat-model-search");
			await modelOption("chatgpt/gpt-6.2-astra").click();
			await page.getByRole("button", { name: /Model: GPT-6.2 Astra/ }).waitFor();
			for (const [provider, key] of [
				["OpenAI API", "openai-api"],
				["ChatGPT", "chatgpt"],
			] as const) {
				await trigger.click();
				await modelSearch().waitFor();
				assert.equal(await modelSearch().inputValue(), "");
				await modelSearch().fill(`${provider} luna`);
				await modelOption(`${key === "chatgpt" ? "openai-api" : "chatgpt"}/gpt-6-luna`).waitFor({ state: "hidden" });
				await modelOption(`${key}/gpt-6-luna`).click();
				await page.getByRole("button", { name: new RegExp(`Model: ${provider} · GPT-6 Luna`) }).waitFor();
			}
			await page.goto(settings);
			await chat.getByText("GPT-5.6 Sol", { exact: true }).waitFor();
		});

		it("allows choosing models and effort with no recommendations", async () => {
			await fake("models?no-recommendations");
			await page.goto(`${url}/agents?workspace`);
			const chat = modelPicker("Default");
			await chat.getByText("GPT-6.3 Astra", { exact: true }).waitFor();
			await chat.click();
			await modelSearch().waitFor();
			assert.equal(await page.getByRole("group", { name: "Recommended", exact: true }).count(), 0);
			await modelSearch().fill("no such model");
			await page.getByText("No matching models.", { exact: true }).waitFor();
			await modelSearch().fill("gpt-5.6-sol");
			await modelOption("chatgpt/gpt-5.6-sol").click();
			await chat.getByText("GPT-5.6 Sol", { exact: true }).waitFor();
			await page.locator('[name="chat-effort"]').selectOption("high");
			await button("Save").click();
			await page.getByText("Saved.").waitFor();
			await page.goto(url);
			await page.getByRole("button", { name: /Model: GPT-5.6 Sol, effort High/i }).click();
			await modelSearch().waitFor();
			assert.equal(await page.getByRole("group", { name: "Recommended", exact: true }).count(), 0);
			assert.ok((await modelKeys()).includes("chatgpt/gpt-6.3-astra"));
			assert.equal(await page.getByRole("button", { name: /^High\b/, pressed: true }).count(), 1);
		});

		it("keeps the draft through sign-in and remembers skipping the optional printer", async () => {
			await account({ signedIn: false, api: { baseUrl: "https://api.openai.com/v1", modelId: "gpt-4.1" } });
			await connection({ step: "unconfigured" });
			await page.goto(url);
			await button("Continue with ChatGPT").waitFor();
			assert.deepEqual(await primaries(), ["Continue with ChatGPT"]);
			await message().fill("A hook for my headphones");
			await shot("first-run");

			await button("Continue with ChatGPT").click();
			await page.getByText("Waiting for ChatGPT").waitFor();
			assert.equal(await link("Open ChatGPT").getAttribute("target"), "_blank");
			await shot("first-run-link");
			await page.reload();
			await link("Open ChatGPT").waitFor();
			await message().fill("A hook for my headphones");

			await account({ signedIn: true });
			await button("Skip for now").waitFor();
			assert.equal(await page.locator(".intro, .specimen").count(), 0);
			assert.ok(await page.locator(".log").evaluate((el) => el.scrollHeight <= el.clientHeight));
			await shot("optional-printer");
			await button("Skip for now").click();
			await page.locator(".starters .button").first().waitFor();
			assert.equal(await message().inputValue(), "A hook for my headphones");
			await page.locator(".intro").waitFor();
			await shot("first-run-no-printer");
			assert.equal(await page.getByText("What is the printer doing?").count(), 0);
			await page.reload();
			await page.locator(".starters .button").first().click();
			assert.match(await message().inputValue(), /^Design /);

			await openPrinter();
			await button("Connect printer").waitFor();
			await shot("connections-unconfigured");
			assert.equal(await page.locator("main input, main textarea").count(), 0);
		});

		it("checks an API token in desktop onboarding and keeps chat usable when the printer goes offline", async () => {
			await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: navigator.userAgent + " Electron/1" }));
			await account({ signedIn: false, api: { baseUrl: "https://api.openai.com/v1", modelId: "gpt-4.1" } });
			await connection({ step: "unconfigured" });
			await page.goto(url);
			await page.getByRole("heading", { name: "Welcome to Brozzle" }).waitFor();
			assert.deepEqual(await primaries(), ["Continue with ChatGPT"]);
			assert.equal(await page.locator(".api-token").count(), 0);
			await shot("onboarding-ai");
			await link("Choose another provider").click();
			await button("Other OpenAI API compatible").click();
			await shot("onboarding-token");
			const token = page.getByLabel("API key", { exact: true });
			await token.fill("invalid");
			await button("Check and save").click();
			await page.getByText("Check your token.").waitFor();
			assert.equal(await token.inputValue(), "");
			await token.fill("test-only");
			await button("Check and save").click();
			await button("Skip for now").waitFor();
			await shot("onboarding-printer");
			await button("Skip for now").click();
			await button("Design a stand for a phone").waitFor();
			await shot("onboarding-studio");
			await connection({ step: "unreachable", problem: "Printer offline" });
			await page.reload();
			await button("Design a stand for a phone").click();
			await page.locator(".send").click();
			await page.getByText("Right. The hook").waitFor();
		});

		it("keeps the studio open when AI disconnects and a configured printer is offline", async () => {
			await account({ signedIn: false, email: "maker@example.com" });
			await connection({ step: "unreachable", problem: "Printer offline" });
			await page.goto(`${url}/?workspace`);
			await page.getByText("No AI provider is connected", { exact: false }).waitFor();
			assert.equal(await page.locator(".onboarding, .eyebrow").count(), 0);
			assert.equal(await button("Use another account").count(), 0);
			await link("Choose another provider").waitFor();
			await account({ signedIn: true });
			await message().fill("A hook");
			await account({ signedIn: false });
			await button("Continue with ChatGPT").waitFor();
			assert.equal(await message().inputValue(), "A hook");
		});

		it("retries the device list without mistaking a settings error for a lost studio", async () => {
			let unavailable = true;
			await page.route(/\/settings\?devices$/, (route) =>
				unavailable
					? route.fulfill({ status: 503 })
					: route.fulfill({
							json: {
								studio: { name: "Workshop", address: "studio.example.com", mac: false, here: false },
								sessions: [true, false].map((current) => ({ id: String(current), current, userAgent: "Safari", createdAt: new Date().toISOString() })),
							},
						}),
			);
			await page.goto(`${url}/devices?workspace`);
			await page.getByText("Couldn’t load the device list.", { exact: false }).waitFor();
			unavailable = false;
			await button("Try again").click();
			await page.getByRole("list", { name: "Signed in to Workshop" }).waitFor();
		});

		it("connects a printer inside onboarding and opens the studio", async () => {
			await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: navigator.userAgent + " Electron/1" }));
			await account({ signedIn: true });
			await connection({ step: "unconfigured" });
			// The server checks the printer again after saving it.
			await page.route("**/api/printer-setup/connect", async (route) => {
				await connection({ step: "ready", printers: [{ ...WORKSHOP, name: "Desk" }], slicer: true });
				await route.fulfill({ json: { name: "Desk" } });
			});
			await page.goto(url);
			await page.getByRole("heading", { name: "Connect a printer?" }).waitFor();
			await shot("onboarding-printer-guide");
			await button("Connect printer").click();
			await page.getByLabel("Printer IP address").fill("192.168.1.25");
			await page.getByLabel("Access code", { exact: true }).fill("abcd1234");
			await shot("onboarding-printer-form");
			await button("Check and save").click();
			await page.getByText("What is the printer doing?").waitFor();
			assert.equal(await page.locator(".onboarding").count(), 0);
		});

		it(
			"finishes the sign-in from another computer with the address of the last page",
			{ skip: isWebkit && "Playwright can't map the name there" },
			async () => {
				await account({ signedIn: false, link: "https://example.com/authorize" });
				await page.goto(url.replace("127.0.0.1", ELSEWHERE));
				const address = page.getByLabel("Address of the last page");
				await address.fill("https://example.com");
				await shot("sign-in-elsewhere");
				await button("Finish sign-in").click();
				await page.getByText("Copy the whole address.").waitFor();
				assert.equal(await address.inputValue(), "");
				// The studio accepts the address before ChatGPT answers. Keep the two responses separate.
				await page.route("**/api/sign-in/finish", (route) => route.fulfill({ json: {} }), { times: 1 });
				await address.fill("http://127.0.0.1:53682/auth/callback?code=x");
				const accepted = page.waitForResponse("**/api/sign-in/finish");
				await button("Finish sign-in").click();
				assert.equal((await accepted).status(), 200);
				await shot("sign-in-accepted");
				assert.ok(await button("Connecting…").isDisabled(), "the form waits for ChatGPT after the studio accepts the address");
				assert.equal(await address.inputValue(), "");
				assert.equal(await page.getByText("ChatGPT connected", { exact: true }).count(), 0);
				await account({ signedIn: false, error: "failed" });
				await page.getByRole("alert").filter({ hasText: "The sign-in failed." }).waitFor();
				assert.equal(await page.getByText("ChatGPT connected", { exact: true }).count(), 0);
				await button("Continue with ChatGPT").click();
				await address.fill("http://127.0.0.1:53682/auth/callback?code=retry");
				await button("Finish sign-in").click();
				await page.getByText("ChatGPT connected", { exact: true }).waitFor();
				await address.waitFor({ state: "detached" });
				await message().fill("Hello");
				await page.locator(".send").click();
				await page.getByText("Right. The hook").waitFor();
			},
		);

		it("says why a sign-in failed and starts another", async () => {
			await connection(ready);
			await account({ signedIn: false, error: "expired" });
			await page.goto(url);
			await page.getByText("The sign-in ran out").waitFor();
			await button("Continue with ChatGPT").click();
			await link("Open ChatGPT").waitFor();
			await account({ signedIn: false, error: "failed" });
			await page.getByText("The sign-in failed.").waitFor();
			await shot("sign-in-failed");
			await account({ signedIn: false, error: "free" });
			await page.getByText("free plan").waitFor();
			await account({ signedIn: true });
			await page.getByText("What is the printer doing?").waitFor();
		});

		it("connects OpenCode Zen without changing the compatible connection", async () => {
			const providers = [
				{ id: "chatgpt", name: "ChatGPT", auth: "oauth", connected: true },
				{ id: "openai-api", name: "OpenAI API", auth: "api-key", connected: false },
				{ id: "openrouter", name: "OpenRouter", auth: "api-key", connected: false },
				{ id: "opencode", name: "OpenCode Zen", auth: "api-key", connected: false },
			];
			await fake(`account?is=${encodeURIComponent(JSON.stringify({ signedIn: true, providers }))}`);
			await page.goto(`${url}/agents?workspace`);
			await button("OpenCode Zen Connect").click();
			assert.equal(await link("Get an OpenCode Zen key").getAttribute("href"), "https://opencode.ai/console/models");
			await page.getByLabel("API key", { exact: true }).fill("test-only");
			await button("Check and save").click();
			await button("OpenCode Zen Connected").waitFor();
			await button("Other OpenAI API compatible").waitFor();
		});

		it("connects Grok with a code to compare and nothing to paste", async () => {
			const grok = (is: object, signedIn = false) =>
				fake(
					`account?is=${encodeURIComponent(
						JSON.stringify({
							signedIn,
							providers: [
								{ id: "chatgpt", name: "ChatGPT", auth: "oauth", connected: false },
								{ id: "grok", name: "Grok", auth: "oauth", connected: false, ...is },
							],
						}),
					)}`,
				);
			await grok({});
			await page.goto(`${url}/agents?workspace`);
			await button("Grok Connect").click();
			await page.getByText("Use your paid Grok plan.").waitFor();
			await shot("grok-connect");
			await button("Continue with Grok").click();
			await button("Grok Finish sign-in").waitFor();
			await page.getByText("FMCW-9GVF").waitFor();
			await page.getByText("Waiting for Grok").waitFor();
			assert.equal(await link("Open Grok").getAttribute("href"), "https://example.com/authorize");
			assert.equal(await page.getByLabel("Address of the last page").count(), 0);
			await shot("grok-code");
			await grok({ error: "declined" });
			await page.getByText("The sign-in was declined in Grok.").waitFor();
			await shot("grok-declined");
			await button("Continue with Grok").click();
			await link("Open Grok").waitFor();
			await grok({ connected: true }, true);
			await page.getByText("Grok connected", { exact: true }).waitFor();
			await button("Grok Connected").click();
			assert.equal(await link("Manage usage").getAttribute("href"), "https://grok.com/dashboard/billing");
			await shot("grok-connected");
			await button("Disconnect").click();
			await button("Grok Connect").waitFor();
		});

		it("opens one provider at a time and keeps the model choices in place", async () => {
			await account({ signedIn: true });
			await page.goto(`${url}/agents?workspace`);
			const model = page.getByRole("combobox", { name: "Default", exact: true });
			await model.selectOption("chatgpt/gpt-6.2-sol");
			const api = page.getByRole("button", { name: /Other OpenAI API compatible/ });
			assert.equal(await page.locator(".provider-list").getByRole("button").count(), 1);
			await api.click();
			const field = page.getByLabel("API key", { exact: true });
			await field.fill("unsaved");
			await page.getByRole("button", { name: /ChatGPT Connected/ }).click();
			await link("Manage usage").waitFor();
			assert.equal(await field.count(), 0);
			await api.click();
			assert.equal(await field.inputValue(), "");
			assert.equal(await model.inputValue(), "chatgpt/gpt-6.2-sol");
			await field.fill("test-only");
			await button("Check and save").click();
			await page.getByRole("button", { name: /Other OpenAI API compatible · Connected/, expanded: false }).waitFor();
			assert.equal(await field.count(), 0);
		});

		it("shows the ChatGPT account, its usage and a sign-in to move off Codex's", async () => {
			const settings = async () => {
				await page.goto(`${url}/agents`);
				await page.getByRole("heading", { level: 2, name: "ChatGPT" }).waitFor();
			};
			await account({ signedIn: true, email: "maker@example.com" });
			await settings();
			await page.getByRole("button", { name: /ChatGPT Connected/ }).click();
			await page.getByText("Signed in as maker@example.com.").waitFor();
			assert.equal(await link("Manage usage").getAttribute("href"), "https://chatgpt.com/settings/usage");
			assert.equal(await button("Continue with ChatGPT").count(), 0);
			await shot("agents-chatgpt");
			await button("Use another account").click();
			await link("Open ChatGPT").waitFor();
			assert.deepEqual(
				(await fake<string[]>("log")).filter((line) => line.startsWith("sign-in")),
				["sign-in with another account"],
			);

			await account({ signedIn: true, legacy: true });
			await page.getByText("Sign in again to move over from the Codex sign-in.").waitFor();
			assert.equal(await button("Use another account").count(), 0);
			await shot("agents-codex");
			await button("Sign in again").click();
			await link("Open ChatGPT").waitFor();
			assert.deepEqual(
				(await fake<string[]>("log")).filter((line) => line.startsWith("sign-in")),
				["sign-in with another account", "sign-in"],
			);

			await account({ signedIn: false, email: "maker@example.com", error: "unrevoked" });
			await page.getByText("ChatGPT didn't confirm it.").waitFor();
			assert.equal(await link("Open ChatGPT settings").getAttribute("href"), "https://chatgpt.com/settings/usage");
			await button("Continue with ChatGPT").waitFor();
			await button("Use another account").waitFor();
			await shot("agents-signed-out");
		});

		it("goes straight to the chat when everything is connected", async () => {
			await page.goto(url);
			await page.getByText("What is the printer doing?").waitFor();
			assert.equal(await page.locator(".first-step").count(), 0);
			await shot("first-run-ready");
			await openPrinter();
			await page.locator(".printers li", { hasText: "Workshop" }).getByText("Ready").waitFor();
			await shot("connections-ready");
			assert.deepEqual(await posts(), []);
		});

		it("keeps the page of a link while something is missing", async () => {
			await account({ signedIn: false });
			await connection({ step: "unconfigured" });
			for (const [path, name] of [
				["projects", "Projects"],
				["slicing", "New print"],
				["prints", "Printing"],
				["agents", "Settings"],
				["printer", "Settings"],
				["connections", "Settings"],
			] as const) {
				// Let the initial queries finish before navigating away from each deep link.
				await page.goto(`${url}/${path}`, { waitUntil: "networkidle" });
				await page.getByRole("heading", { level: 1, name }).waitFor();
				assert.equal(new URL(page.url()).pathname, `/${path}`);
				if (path === "slicing") await page.getByText("No designs yet", { exact: true }).waitFor();
			}
			await page.goto(`${url}/prints`);
			await link("Connect a printer").click();
			await page.waitForURL("**/printer");
		});

		it("updates the Printing indicator as printer availability changes", async () => {
			await page.goto(`${url}/designs`);
			if (mobile) await openMenu(page);
			const printing = page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Printing", exact: true });
			const status = printing.locator(".printer-status");
			const active = status.and(page.locator('[data-state="printing"]'));
			const attention = status.and(page.locator('[data-state="attention"]'));
			const busy = { ...WORKSHOP, state: "busy" };
			await connection({ ...ready, printers: [busy] });
			await active.waitFor();
			assert.equal(await printing.getAttribute("aria-description"), "Print in progress");
			await shot("printing-active");
			await connection(ready);
			await status.waitFor({ state: "detached" });
			await shot("printing-idle-menu");
			await connection({ step: "unreachable", problem: "Printer offline" });
			await attention.waitFor();
			await shot("printing-attention");
			await connection({ ...ready, printers: [busy] });
			await active.waitFor();
			for (const change of [{ state: "offline" }, { problem: "Check printer setup" }]) {
				await connection({ ...ready, printers: [busy, { ...WORKSHOP, id: 2, name: "Garage", ...change }] });
				await attention.waitFor();
				await connection({ ...ready, printers: [busy] });
				await active.waitFor();
			}
			for (const step of ["checking", "unconfigured"]) {
				await connection({ step });
				await status.waitFor({ state: "detached" });
				await printing.waitFor();
				await connection({ ...ready, printers: [busy] });
				await active.waitFor();
			}
		});

		it("shows on the Printing page what the menu's dot says", async () => {
			const job = { name: "hook-v1", paused: false, progress: 62, minutesLeft: 107 };
			await page.goto(`${url}/prints`);
			const dot = page.getByRole("navigation", { name: "Views" }).locator(".printer-status");
			const says = async (state: string, shown: string, name: string) => {
				assert.equal(await printers().getByText("Printer connected").count(), 0);
				await printers().locator("li", { hasText: "Workshop" }).getByText(shown, { exact: true }).waitFor();
				assert.equal(await printers().getByRole("link", { name: "Fix in Settings" }).count(), state === "attention" ? 1 : 0);
				assert.equal(await printers().getAttribute("data-state"), state);
				if (mobile) {
					await page.getByRole("button", { name: state === "printing" ? "Menu, a print is running" : "Menu", exact: true }).waitFor();
				} else {
					if (state === "connected") assert.equal(await dot.count(), 0);
					else assert.equal(await dot.getAttribute("data-state"), state);
				}
				await shot(name);
			};
			await says("connected", "Ready", "printing-idle");
			// A printer named after its model shows the model once.
			await connection({ ...ready, printers: [{ ...WORKSHOP, name: "P1S", nozzle: "0.4", amsSpools: 2 }] });
			await printers().getByText("0.4 mm nozzle · 2 AMS spools").waitFor();
			await printers().locator('img[src="/p1s.svg"]').waitFor();
			await printers().locator("li strong", { hasText: "P1S" }).waitFor();
			assert.equal(await printers().locator("li").getByText("P1S", { exact: true }).count(), 1);
			await connection({ ...ready, printers: [{ ...WORKSHOP, model: null }] });
			await printers().locator('img[src="/printer.svg"]').waitFor();
			assert.equal(
				await printers()
					.getByText(/AMS spool/)
					.count(),
				0,
			);
			await connection({ ...ready, printers: [{ ...WORKSHOP, state: "busy", job }] });
			await printers().getByText("1 h 47 min left").waitFor();
			await says("printing", "Printing", "printing-busy");
			await connection({ ...ready, printers: [{ ...WORKSHOP, state: "busy", job: { ...job, paused: true } }] });
			// The page hears of the pause after the fake answers, so count the time left once it shows Paused.
			await says("connected", "Paused", "printing-paused");
			assert.equal(await printers().getByText("left").count(), 0);
			const stopped = { ...WORKSHOP, state: "busy", job: { ...job, paused: true }, problem: "It paused the print with an error. See its screen." };
			await connection({ ...ready, printers: [stopped, { ...WORKSHOP, id: 2, name: "Garage", state: "offline" }] });
			await printers().getByText("See its screen.", { exact: false }).waitFor();
			await printers().locator("li", { hasText: "Garage" }).getByText("Offline").waitFor();
			await says("attention", "Error", "printing-error");
			await printers().getByRole("link", { name: "Fix in Settings" }).click();
			await page.waitForURL("**/printer");
		});

		// Without a printer, only the slicer in the page prepares a print.
		it("keeps preparation available without a printer and offers setup from both printing views", { skip: without("slicer") }, async () => {
			await fake("reset");
			await connection({ step: "unconfigured" });
			await page.goto(`${url}/designs`);
			if (mobile) await openMenu(page);
			await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Printing" }).click();
			await page.waitForURL(`${url}/prints`);
			await page.getByRole("heading", { name: "Printing", level: 1 }).waitFor();
			await link("Connect a printer").waitFor();
			await shot("queue-no-printer");
			await link("New print").click();
			await page.waitForURL(`${url}/slicing`);
			await page.getByRole("heading", { name: "New print", level: 1 }).waitFor();
			await page.getByRole("region", { name: "Slice a design" }).waitFor();
			await shot("add-item-no-printer");
			await page.goto(`${url}/slicing?job=c3`);
			await page.getByRole("button", { name: "Layers", exact: true }).click();
			await page.getByText("Layer 11 of 20").waitFor();
			await link("G-code").waitFor();
			await link("Connect a printer").waitFor();
			assert.equal(await button("Add to queue").count(), 0);
			await shot("prepare-no-printer");
			await link("Connect a printer").click();
			await page.waitForURL("**/printer");
			assert.deepEqual(await posts(), []);
		});

		it("shows what is in the way of the printer, and that it came back", async () => {
			await fake("reset");
			await connection({ step: "unreachable", problem: "The saved printers can't be read." });
			await willFind({ step: "ready", printers: [{ ...WORKSHOP, state: "offline" }], slicer: false });
			await page.goto(`${url}/prints`);
			await printers().getByText("The saved printers can't be read.").waitFor();
			await printers().getByRole("link", { name: "Fix in Settings" }).click();
			await page.getByRole("status").getByText("The saved printers can't be read.").waitFor();
			await page.getByText("enter a new address or access code").waitFor();
			await shot("connections-unreachable");
			await button("Check again").click();
			await page.getByRole("status", { name: "Checking" }).waitFor();
			await page.locator(".printers li", { hasText: "Workshop" }).getByText("Offline").waitFor();
			await page.getByText("npm run engines", { exact: true }).waitFor();
			await button("Check again").waitFor();
			assert.deepEqual(await posts(), ["POST /api/connection"]);
		});

		it("tells a studio that printed through Bambuddy to connect the printer directly", async () => {
			const retired =
				"Brozzle no longer prints through Bambuddy. Connect your printer to Brozzle directly over your local network, with its IP address and access code. Your designs, chats and print history stay.";
			await account({ signedIn: true });
			await connection({ step: "unconfigured", problem: retired, slicer: true });
			await page.goto(`${url}/printer`);
			await page.getByText("Connect your printer directly").waitFor();
			await page.getByRole("status").getByText(retired).waitFor();
			await button("Connect printer").waitFor();
			assert.doesNotMatch(await page.locator("main").innerText(), /npm run connect|docker exec|Advanced settings/);
			await shot("bambuddy-retired-settings");
			await page.goto(`${url}/prints`, { waitUntil: "networkidle" });
			await page.getByRole("status").getByText(retired).waitFor();
			await link("Connect a printer").waitFor();
			await shot("bambuddy-retired-printing");
			await connection({ step: "unconfigured", slicer: true });
			await page.getByText("Bambuddy").waitFor({ state: "detached" });
			await connection(ready);
			await link("Connect a printer").waitFor({ state: "hidden" });
		});

		it("says for each of the studio's own printers what is in the way", async () => {
			const own = (printers: object[], is = {}) => connection({ step: "ready", printers, slicer: true, ...is });
			const offline = { ...WORKSHOP, state: "offline", problem: "It doesn't answer. Check that it is on, and that its address is still the same." };
			await own([offline], { step: "unreachable", problem: "Workshop isn't connected." });
			await page.goto(`${url}/prints`);
			await printers().locator("li", { hasText: "It doesn't answer." }).getByText("Offline").waitFor();
			await printers().getByRole("link", { name: "Fix in Settings" }).click();
			await page.locator(".printers li", { hasText: "It doesn't answer." }).getByText("Offline").waitFor();
			await page.getByText("enter a new address or access code").waitFor();
			await button("Add printer").waitFor();
			assert.equal(await button("Connect printer").count(), 0);
			assert.equal(await page.getByText("Bambuddy").count(), 0);
			await shot("connections-own-offline");
			await own(
				[
					WORKSHOP,
					{
						id: 2,
						name: "Garage",
						model: "A1 mini",
						state: "ready",
						problem: "It only takes commands from Bambu Lab's own software. Turn on Developer Mode on the printer.",
					},
				],
				{ slicer: false },
			);
			await page.locator(".printers li", { hasText: "Turn on Developer Mode" }).getByText("Not ready").waitFor();
			await page.getByText("npm run engines", { exact: true }).waitFor();
			assert.equal(await page.getByText("Bambuddy").count(), 0);
			await shot("connections-own");
		});

		it("tests printer control only on request in Settings", async () => {
			await connection(ready);
			await page.route("**/api/notifications", (route) => route.fulfill({ json: { watching: false, connected: true } }));
			const sent: unknown[] = [];
			let result = "accepted";
			await page.route("**/api/printer-setup/test", async (route) => {
				sent.push(route.request().postDataJSON());
				if (result === "error") return route.fulfill({ status: 429, json: { error: "Try again later." } });
				await route.fulfill({ json: { result } });
			});
			await page.goto(url + "/printer");
			const toggle = page.getByText("Test printer control", { exact: true });
			await shot("control-collapsed");
			await toggle.click();
			await page.getByText(/Resends the current/).waitFor();
			assert.deepEqual(sent, []);
			await shot("control-settings");
			await button("Run test").click();
			await page.getByText(/Control confirmed/).waitFor();
			assert.deepEqual(sent, [{ printerId: 1 }]);
			await shot("control-accepted");
			await page.goto(url + "/prints");
			await printers().getByRole("link", { name: "Printer settings" }).click();
			await toggle.click();
			for (const [outcome, text] of [
				["blocked", "Control blocked"],
				["unknown", "Control unconfirmed"],
				["busy", "The printer is busy."],
				["unavailable", "Couldn’t safely resend"],
				["error", "Try again later."],
			] as const) {
				result = outcome;
				await button("Run test").click();
				await page.locator(".printer-control").getByText(text).waitFor();
				await shot("control-" + result);
			}
			assert.equal(sent.length, 6);
			await connection({ ...ready, printers: [{ ...WORKSHOP, state: "busy" }] });
			await toggle.waitFor({ state: "detached" });
		});

		it("lists several printers without asking for one", async () => {
			await connection({
				step: "ready",
				printers: [
					WORKSHOP,
					{ id: 2, name: "Garage", model: "X1C", state: "busy" },
					{ id: 3, name: "Attic, with a rather long name", model: "A1 mini", state: "offline" },
				],
				slicer: true,
			});
			await page.goto(`${url}/printer`);
			await page.locator(".printers li").nth(2).waitFor();
			assert.equal(await page.locator("main select, main input").filter({ visible: true }).count(), 0);
			await shot("connections-several");
		});

		it("offers no sign-in without a studio", async () => {
			await fake("alone");
			await page.goto(url + "/chat");
			await page.getByRole("heading", { name: "Get started" }).waitFor();
			assert.equal(await button("Copy the install command").isVisible(), !mobile);
			// A phone can't install it: it scans the code the Mac shows.
			assert.equal(await page.getByText("scan the code with this phone").isVisible(), mobile);
			assert.equal(await page.getByLabel("Studio address").isVisible(), false);
			await shot("get-started");
			const streams: string[] = [];
			page.on("request", (request) => {
				if (new URL(request.url()).pathname === "/api/events") streams.push(request.url());
			});
			await page.goto(url);
			await page.getByRole("heading", { level: 1, name: "Open a design" }).waitFor();
			assert.equal(await page.getByRole("navigation", { name: "Views" }).count(), 0);
			assert.equal(await page.getByText("Sign in").count(), 0);
			await page.goto(`${url}/printer`);
			await page.getByText("Nothing to connect").waitFor();
			assert.deepEqual(streams, []);
		});

		it("remembers the studios opened from the public site", { skip: mobile }, async () => {
			await fake("alone");
			const [home, work] = ["https://home.example.com:8443", "https://work.example.com"];
			for (const origin of [home, work]) await page.route(origin + "/**", (route) => route.fulfill({ contentType: "text/html", body: `<h1>${origin}</h1>` }));
			const start = async () => {
				await page.goto(url + "/chat");
				await page.getByRole("heading", { level: 1 }).waitFor();
			};
			await start();
			await shot("studios-none");
			await page.getByText("Connect to your studio").click();
			await page.getByLabel("Studio address").fill("javascript:alert(1)");
			await button("Open studio").click();
			await page.getByRole("alert").getByText("Enter an address").waitFor();
			await shot("studios-wrong");
			// A link from the settings signs this browser in, and only the address is remembered.
			await page.getByLabel("Studio address").fill(home + "/login#code=secret-code");
			await button("Open studio").click();
			await page.waitForURL(home + "/login#code=secret-code");
			await start();
			const picker = page.getByRole("combobox", { name: "Studio" });
			const offered = () => picker.locator("option").allTextContents();
			assert.deepEqual(await offered(), ["home.example.com:8443", "Another studio…"]);
			assert.ok(!(await page.evaluate(() => JSON.stringify(Object.entries(localStorage)))).includes("secret-code"));
			await picker.selectOption("Another studio…");
			await page.getByLabel("Studio address").fill("work.example.com");
			await shot("studios-another");
			await button("Open studio").click();
			await page.waitForURL(work + "/");
			await start();
			await shot("studios");
			assert.deepEqual(await offered(), ["work.example.com", "home.example.com:8443", "Another studio…"]);
			// The one opened last is the one offered first.
			await picker.selectOption("home.example.com:8443");
			await button("Open studio").click();
			await page.waitForURL(home + "/");
			await start();
			assert.equal(await picker.inputValue(), home);
			await button("Forget home.example.com:8443").click();
			assert.deepEqual(await offered(), ["work.example.com", "Another studio…"]);
			await button("Forget work.example.com").click();
			await page.getByRole("heading", { name: "Get started" }).waitFor();
			await page.reload();
			await page.getByRole("heading", { name: "Get started" }).waitFor();
		});

		it("fits a narrow phone", { skip: !mobile }, async () => {
			await page.setViewportSize({ width: 320, height: 568 });
			await account({ signedIn: false, link: "https://example.com/authorize" });
			await page.goto(url);
			await link("Open ChatGPT").waitFor();
			await page.getByText("Stuck after allowing it?").click();
			await shot("narrow-sign-in");
			const bar = await page.locator(".chat .bar").evaluate((bar) => bar.scrollWidth - bar.clientWidth);
			assert.ok(bar <= 0, `the bar is ${bar} px too wide`);
			await connection({ step: "unconfigured" });
			await page.goto(`${url}/printer`);
			await page.getByRole("button", { name: "Connect printer" }).waitFor();
			await shot("narrow-connections");
		});
	});
}

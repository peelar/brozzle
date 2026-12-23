import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch, reportPicker } from "../web/test/browser/launch.ts";
import { access, signInOwner } from "./access.ts";

test("photos, files, dictation and a durable optional measurement form", { timeout: 90000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "compose-"));
	const model = process.env.TEST_COHERE_MODEL;
	if (model) {
		assert.ok(process.env.COHERE_HELPER);
		mkdirSync(join(data, "speech"));
		symlinkSync(model, join(data, "speech/cohere-transcribe-2.0-Q4_K_M.gguf"));
	}
	const key = crypto.randomUUID();
	const calls = [];
	const speech = join(data, "speech.wav");
	const phrase = "Please design a small box for my desk.";
	if (process.platform === "darwin") execFileSync("say", ["-v", "Samantha", "-o", speech, "--data-format=LEI16@16000", phrase]);
	else execFileSync("espeak-ng", ["-s", "145", "-w", speech, phrase]);
	const clips = [];
	const dimensions = {
		title: "Your drawer",
		fields: [
			{ object: "Drawer", label: "Inside width" },
			{ object: "Drawer", label: "Inside depth" },
			{ object: "Drawer", label: "Inside height", suggested: 60 },
		],
	};
	const api = createServer(async (req, res) => {
		if (req.headers.authorization !== "Bearer " + key) return res.writeHead(401).end();
		if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "gpt-4.1" }] }));
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const body = Buffer.concat(chunks);
		if (req.url === "/v1/audio/transcriptions") {
			clips.push(req.url);
			return res.writeHead(400).end();
		}
		const input = JSON.parse(body);
		if (!input.stream) return res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
		// The request that names the chat has no tools.
		if (input.tools) calls.push(input);
		const ask = input.tools && calls.length % 2 === 1;
		const delta = ask
			? {
					role: "assistant",
					tool_calls: [{ index: 0, id: "fit_" + calls.length, type: "function", function: { name: "ask_dimensions", arguments: JSON.stringify(dimensions) } }],
				}
			: { role: "assistant", content: "Measurements received " + calls.length };
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end("data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: ask ? "tool_calls" : "stop" }] }) + "\n\ndata: [DONE]\n\n");
	});
	api.listen(0, "127.0.0.1");
	await once(api, "listening");
	const start = (port) =>
		fork(new URL("../src/server.ts", import.meta.url), [], {
			env: {
				...process.env,
				DATA_DIR: data,
				COHERE_HELPER: model ? process.env.COHERE_HELPER : "",
				PORT: String(port),
				BROZZLE_DESKTOP: "1",
				OPENAI_BASE_URL: "http://127.0.0.1:" + api.address().port + "/v1",
			},
		});
	let server = start(0);
	const stop = async () => {
		const exit = once(server, "exit");
		server.kill();
		await exit;
	};
	t.after(async () => {
		await stop();
		api.closeAllConnections();
		api.close();
		rmSync(data, { recursive: true, force: true });
	});
	const [port] = await once(server, "message");
	const origin = "http://127.0.0.1:" + port;
	const { cookie } = await signInOwner(server, origin);
	assert.ok((await access(origin, "/api/token", { key }, cookie)).ok);
	const endpoint = origin + "/api/dictation";
	const pcm = (session, signal, size = 64000) =>
		fetch(endpoint, {
			method: "POST",
			headers: { origin, cookie: session, "content-type": "application/octet-stream" },
			body: new Uint8Array(size),
			signal,
		});
	assert.equal((await pcm("")).status, 401);
	if (model) {
		const waitFor = async (ready) => {
			for (let i = 0; i < 300; i++) {
				const health = await (await fetch(origin + "/api/health")).json();
				if ((health.dictation === "cohere") === ready) return;
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			assert.fail("Unexpected server dictation availability");
		};
		await waitFor(true);
		assert.equal((await pcm(cookie, undefined, 3)).status, 400);
		assert.equal((await fetch(origin + "/api/dictation/prepare", { method: "POST", headers: { origin, cookie } })).status, 204);
		// A second recording waits for the loaded model instead of falling back to the browser's slower Whisper.
		const abort = new AbortController();
		const running = pcm(cookie, abort.signal, 16000 * 4 * 60).catch((e) => e.name);
		const waiting = pcm(cookie);
		await new Promise((resolve) => setTimeout(resolve, 500));
		abort.abort();
		assert.equal(await running, "AbortError");
		assert.equal((await waiting).status, 200);
		await waitFor(true);
	} else assert.equal((await pcm(cookie)).status, 503);
	const browser = await launch();
	t.after(() => browser.close());
	const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
	page.setDefaultTimeout(12000);
	await reportPicker(page);
	const pageErrors = [];
	page.on("pageerror", (e) => pageErrors.push(e.message));
	const [name, value] = cookie.split(";")[0].split("=");
	await page.context().addCookies([{ url: origin, name, value }]);
	const requests = [];
	page.context().on("request", (request) => requests.push(request));
	await page.addInitScript((wav) => {
		if (!navigator.mediaDevices) return;
		const getUserMedia = async () => {
			if (window.deny) throw new DOMException("Denied", "NotAllowedError");
			const audio = new AudioContext();
			const output = audio.createMediaStreamDestination();
			const source = audio.createBufferSource();
			source.buffer = await audio.decodeAudioData(Uint8Array.from(atob(wav), (c) => c.charCodeAt(0)).buffer);
			source.connect(output);
			source.onended = () => {
				if (window.track === output.stream.getAudioTracks()[0]) window.finished = true;
			};
			source.start(audio.currentTime + 0.25);
			window.track = output.stream.getAudioTracks()[0];
			return output.stream;
		};
		Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia } });
	}, readFileSync(speech).toString("base64"));
	await page.goto(origin + "/");
	const button = (name) => page.getByRole("button", { name, exact: true });
	await button("Skip for now").click();
	const message = page.getByLabel("Message", { exact: true });
	await message.fill("Design");
	requests.length = 0;
	await page.evaluate(() => (window.deny = true));
	await button("Dictate").click();
	await page.getByText("Allow microphone access to dictate.").waitFor();
	await page.evaluate(() => (window.deny = false));
	// Cancelled any sooner, a recording doesn't ask the studio to get ready.
	await Promise.all([page.waitForRequest(endpoint + "/prepare"), button("Dictate").click()]);
	await button("Cancel dictation").click();
	assert.equal(await message.inputValue(), "Design");
	assert.equal(clips.length, 0);
	await button("Dictate").click();
	await page.locator(".prompt").getByRole("button", { name: "Done" }).waitFor();
	await page.locator(".prompt").getByText("Recording").waitFor();
	assert.equal(await message.isVisible(), false);
	assert.ok(await page.locator(".prompt").evaluate((box) => box.scrollWidth <= box.clientWidth));
	// The synthetic speech must draw real amplitude away from the centre line.
	await page.waitForFunction(() => {
		const canvas = document.querySelector(".prompt canvas");
		const ctx = canvas.getContext("2d");
		return ctx.getImageData(0, 0, canvas.width, canvas.height / 4).data.some((n) => n > 0);
	});
	await page.waitForFunction(() => window.finished);
	await page.waitForTimeout(250);
	await button("Done").click();
	await page
		.locator(".prompt")
		.getByText(model ? "Typing it up in the studio…" : /^(Loading speech model|Typing it up on this device)…/)
		.waitFor();
	await page.locator(".speech-pulse").waitFor();
	assert.ok(await page.locator(".speech-pulse").evaluate((el) => el.getAnimations({ subtree: true }).length > 0));
	await page.waitForFunction(() => document.querySelector("textarea") !== null, undefined, { timeout: 50000 });
	assert.deepEqual(
		requests.filter((r) => r.method() !== "GET").map((r) => r.url()),
		// The cancelled recording asked the studio to get ready too.
		[endpoint + "/prepare", endpoint + "/prepare", ...(model ? [endpoint] : [])],
	);
	assert.ok(requests.every((r) => new URL(r.url()).origin === origin));
	assert.equal(
		requests.some((r) => r.url().includes("/engines/speech/")),
		!model,
	);
	assert.match(await message.inputValue(), /^Design .*box/i);
	assert.equal(await page.evaluate(() => window.track.readyState), "ended");
	assert.equal(clips.length, 0);
	assert.equal(calls.length, 0);
	for (const [label, file] of [
		[
			/^Add photos/,
			{
				name: "photo.png",
				mimeType: "image/png",
				buffer: Buffer.from(await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]), "base64"),
			},
		],
		[/^Attach files/, { name: "spec.md", mimeType: "text/markdown", buffer: Buffer.from("Leave a gap for cables.") }],
	]) {
		const [picker] = await Promise.all([
			page.waitForEvent("filechooser"),
			(async () => (await button("Add").click(), await page.getByRole("button", { name: label }).click()))(),
		]);
		await picker.setFiles(file);
		await page.getByLabel("Remove " + file.name).waitFor();
	}
	await button("Send").click();
	const form = page.getByRole("form", { name: "Dimensions" });
	await form.waitFor();
	assert.ok(calls[0].tools.some((t) => t.function.name === "ask_dimensions"));
	assert.match(JSON.stringify(calls[0].messages), /Leave a gap for cables/);
	assert.match(JSON.stringify(calls[0].messages), /image_url/);
	const current = page.url();
	await page.goto("about:blank");
	await stop();
	server = start(port);
	assert.equal((await once(server, "message"))[0], port);
	await page.goto(current);
	await form.waitFor();
	// Nothing is drawn: the form asks about the drawer, not the part.
	assert.equal(await form.getByRole("img").count(), 0);
	await form.getByRole("spinbutton", { name: "Drawer inside width" }).fill("412.5");
	await form.getByRole("spinbutton", { name: "Drawer inside depth" }).fill("470");
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	const [submission] = await Promise.all([page.waitForRequest(origin + "/api/dimensions"), button("Use measurements").click()]);
	await page.getByText("Measurements received 2").waitFor();
	assert.match(JSON.stringify(calls[1].messages.at(-1)), /Drawer inside width 412.5 mm · Drawer inside depth 470 mm · Drawer inside height 60 mm/);
	assert.equal((await access(origin, "/api/dimensions", submission.postDataJSON(), cookie)).status, 400);
	await page.getByText(/Drawer inside width 412[.]5 mm/).waitFor();
	dimensions.title = "Your display and shelf";
	dimensions.fields = [
		{ object: "Display", label: "Width", suggested: 170 },
		{ object: "Shelf", label: "Depth" },
	];
	await message.fill("Make a case for my display");
	await button("Send").click();
	await form.waitFor();
	assert.deepEqual(await form.locator("legend").allTextContents(), ["Display", "Shelf"]);
	await button("Skip").click();
	await page.getByText("Measurements received 4").waitFor();
	await page.getByText("Measurements skipped").waitFor();
	assert.match(JSON.stringify(calls[3].messages.at(-1)), /skipped measurements/);
	assert.deepEqual(pageErrors, []);
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { launch, reportPicker } from "./launch.ts";
import { attachments, close, open } from "./fake-server.ts";

test("chat sends model and photo attachments intact, including the STP alias", async (t) => {
	const url = await open();
	t.after(close);
	const browser = await launch();
	t.after(() => browser.close());
	const page = await browser.newPage();
	await reportPicker(page);
	page.setDefaultTimeout(5000);
	await fetch(url + "/fake/reset?empty=1");
	await page.goto(url);
	const [chooser] = await Promise.all([
		page.waitForEvent("filechooser"),
		(async () => (await page.getByRole("button", { name: "Add", exact: true }).click(), await page.getByRole("button", { name: /^Attach files/ }).click()))(),
	]);
	const accepted = (await chooser.element().getAttribute("accept"))!.split(",").map((s) => s.trim());
	const models = await Promise.all(
		["stl", "step", "stp", "3mf"].map(async (ext) => {
			assert.ok(accepted.includes("." + ext), ext);
			const path = join(import.meta.dirname, "../../verify/fixtures/block." + (ext === "stp" ? "step" : ext));
			return { name: "block." + ext, mimeType: "application/octet-stream", buffer: await readFile(path) };
		}),
	);
	const photos = await page.evaluate(() => {
		const canvas = document.createElement("canvas");
		canvas.width = canvas.height = 8;
		return ["image/jpeg", "image/png", "image/webp"].map((mimeType) => ({
			name: "photo." + mimeType.split("/")[1],
			mimeType,
			data: canvas.toDataURL(mimeType).split(",")[1]!,
		}));
	});
	const inputs = [
		...models,
		...photos.map(({ data, ...file }) => {
			assert.ok(accepted.includes(file.mimeType));
			return { ...file, buffer: Buffer.from(data, "base64") };
		}),
	];
	await chooser.setFiles(inputs);
	await page.getByLabel("Message", { exact: true }).fill("Check dimensions");
	const [sent] = await Promise.all([page.waitForResponse(url + "/api/messages"), page.locator(".send").click()]);
	assert.ok(sent.ok());
	assert.deepEqual(
		attachments.map((file) => file.name),
		inputs.map((input) => input.name),
	);
	for (const [i, file] of attachments.entries()) assert.deepEqual(Buffer.from(await file.arrayBuffer()), inputs[i]!.buffer, file.name);
});

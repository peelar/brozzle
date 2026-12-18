import assert from "node:assert/strict";
import { test } from "node:test";
import { launch } from "./launch.ts";
import { ask, close, open } from "./fake-server.ts";
import type { DimensionRequest } from "../../../src/api.ts";

const dimensions: DimensionRequest = {
	task: "measure-board",
	title: "Display board",
	fields: [
		{ object: "Board", label: "Width", suggested: 60 },
		{ object: "Board", label: "Depth", suggested: 40 },
	],
};

test("a local photo estimate fills one editable dimension and is never attached", async (t) => {
	const url = await open();
	t.after(close);
	const browser = await launch();
	t.after(() => browser.close());
	for (const mobile of [true, false]) {
		const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1120, height: 840 }, isMobile: mobile, hasTouch: mobile });
		page.setDefaultTimeout(5000);
		ask("5", { tool: "ask_dimensions", ...dimensions });
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.goto(url + "/chats/5");
		await page.getByRole("button", { name: "Measure from photo" }).click();
		const dialog = page.getByRole("dialog");
		await dialog.getByLabel("Square side (mm)").fill("50");
		await dialog.getByLabel("Dimension").selectOption({ index: 1 });
		const data = await page.evaluate(() => {
			const image = document.createElement("canvas");
			image.width = 800;
			image.height = 500;
			const ctx = image.getContext("2d")!;
			ctx.fillStyle = "#b5a790";
			ctx.fillRect(0, 0, 800, 500);
			ctx.shadowColor = "#44331c65";
			ctx.shadowBlur = 12;
			ctx.shadowOffsetY = 6;
			ctx.fillStyle = "#fffef8";
			ctx.fillRect(80, 120, 240, 240);
			ctx.fillStyle = "#215447";
			ctx.fillRect(400, 120, 320, 216);
			ctx.shadowBlur = ctx.shadowOffsetY = 0;
			for (const x of [421, 699])
				for (const y of [142, 314]) {
					ctx.beginPath();
					ctx.arc(x, y, 10, 0, Math.PI * 2);
					ctx.fillStyle = "#b5a790";
					ctx.fill();
					ctx.strokeStyle = "#deb753";
					ctx.lineWidth = 6;
					ctx.stroke();
				}
			ctx.fillStyle = "#181c22";
			ctx.fillRect(452, 152, 216, 152);
			ctx.fillStyle = "#e9e9df";
			ctx.fillRect(462, 162, 196, 132);
			return image.toDataURL().split(",")[1]!;
		});
		const uploads: string[] = [];
		page.on("request", (req) => {
			if (req.method() === "POST") uploads.push(req.url());
		});
		if (mobile) {
			const capture = dialog.locator("input[capture=environment]");
			await capture.setInputFiles({ name: "board.png", mimeType: "image/png", buffer: Buffer.from(data, "base64") });
		} else {
			const dataTransfer = await page.evaluateHandle((base64) => {
				const transfer = new DataTransfer();
				const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
				transfer.items.add(new File([bytes], "board.png", { type: "image/png" }));
				return transfer;
			}, data);
			await dialog.dispatchEvent("dragenter", { dataTransfer });
			await dialog.dispatchEvent("drop", { dataTransfer });
			assert.equal(await page.getByText("board.png").count(), 0);
		}
		const canvas = dialog.locator("canvas");
		await canvas.waitFor();
		const box = (await canvas.boundingBox())!;
		const use = dialog.getByRole("button", { name: "Use estimate" });
		assert.ok(await use.isDisabled());
		await dialog.getByText(/Check the square/).waitFor();
		const manual = [
			[80, 120],
			[320, 120],
			[320, 360],
			[80, 360],
		];
		if (!mobile) await dialog.getByText("Reset", { exact: true }).click();
		for (const [x, y] of [...(mobile ? [] : manual), [400, 120], [400, 336]]) {
			const position = { x: (x * box.width) / 800, y: (y * box.height) / 500 };
			if (mobile) await canvas.tap({ position });
			else await canvas.click({ position });
		}
		await page.screenshot({ path: `screenshots/photo-${mobile ? "phone" : "desktop"}.png`, animations: "disabled" });
		assert.ok(await use.isEnabled());
		if (!mobile) {
			await dialog.getByRole("button", { name: "Undo point" }).click();
			await dialog.getByRole("button", { name: "Use estimate", disabled: true }).waitFor();
			await canvas.click({ position: { x: (400 * box.width) / 800, y: (336 * box.height) / 500 } });
		}
		assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
		await use.click();
		assert.equal(await page.getByRole("spinbutton", { name: "Board width" }).inputValue(), "60");
		const depth = page.getByRole("spinbutton", { name: "Board depth" });
		assert.ok(Math.abs(Number(await depth.inputValue()) - 45) < 1);
		await page.getByText("· Estimate").filter({ visible: true }).waitFor();
		if (mobile) await depth.fill("44.8");
		const submitted = Number(await depth.inputValue());
		assert.deepEqual(uploads, []);
		await page.route("**/api/dimensions", (route) => route.fulfill({ json: {} }));
		const [request] = await Promise.all([page.waitForRequest(url + "/api/dimensions"), page.getByRole("button", { name: "Use measurements" }).click()]);
		assert.deepEqual(request.postDataJSON(), { chat: "5", task: "measure-board", values: [60, submitted], photoEstimates: [false, !mobile], skip: false });
		await page.close();
	}
});

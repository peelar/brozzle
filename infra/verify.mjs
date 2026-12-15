import { verifyAccounts } from "./verify-accounts.mjs";
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { chromium } from "playwright";
import { build } from "rolldown";

const { output } = await build({ input: "worker.ts", write: false, output: { format: "esm" } });
const mf = new Miniflare(convertV4MiniflareOptions({
	durableObjects: { ACCOUNTS: { className: "Accounts", useSQLite: true } },
	modules: true, script: output[0].code, compatibilityDate: "2026-11-17",
	assets: { directory: "./public", binding: "ASSETS", run_worker_first: true, routerConfig: { has_user_worker: true } },
}));
try {
	const origin = (await mf.ready).origin;
	for (const name of await readdir("public")) assert.ok((await stat("public/" + name)).size <= 25 * 1024 ** 2);
	const get = (path, init) => fetch(origin + path, init);
	assert.equal((await get("/", { method: "HEAD" })).status, 200);
	assert.match((await get("/")).headers.get("content-type"), /^text\/html/);
	for (const path of ["/api/health", "/api/events", "/engines/missing", "/assets/missing"]) {
		assert.equal((await get(path, { headers: { Accept: "text/html" } })).status, 404, path);
	}
	assert.equal((await get("/api/print", { method: "POST" })).status, 405);
	assert.equal((await get("/designs/example", { headers: { Accept: "text/html" } })).status, 200);
	for (const id of ["cad", "solidcraft", "slicer"]) {
		const dir = "../engines/" + id;
		const wasm = (await readdir(dir)).find(name => name.endsWith(".wasm.gz"));
		const path = "/engines/" + id + "/" + wasm.slice(0, -3);
		const response = await get(path);
		assert.equal(response.headers.get("content-type"), "application/wasm");
		assert.equal(response.status, 200);
		assert.ok(Buffer.from(await response.arrayBuffer()).equals(gunzipSync(await readFile(dir + "/" + wasm))), path);
		assert.equal((await get(path, { headers: { "If-None-Match": response.headers.get("etag") } })).status, 304);
		console.log(id, "WASM matches installed engine");
	}
	const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
	try {
		await verifyAccounts(browser, origin);
		const page = await browser.newPage();
		page.setDefaultTimeout(30000);
		const errors = [];
		page.on("pageerror", error => errors.push(error.message));
		page.on("response", response => {
			if (response.status() >= 400 && new URL(response.url()).pathname !== "/api/health") errors.push(response.url());
		});
		await page.goto(origin + "/chat");
		await page.getByRole("heading", { name: "Get started" }).waitFor();
		assert.equal(await page.locator(".shell").count(), 0);
		const header = await page.locator(".onboarding header").boundingBox();
		const content = await page.locator(".onboarding section").boundingBox();
		assert.ok(content.y >= header.y + header.height - 1);
		await page.getByRole("link", { name: "Continue in browser" }).click();
		await page.waitForURL(origin + "/browser-printer");
		await page.getByLabel("Printer model").selectOption({ label: "Bambu Lab A1 mini" });
		await page.getByText("180 × 180 × 180 mm", { exact: false }).waitFor();
		await page.getByLabel("Filament").selectOption("PETG");
		await page.getByRole("button", { name: "Save and open a design" }).click();
		await page.waitForURL(origin + "/open");
		await page.reload();
		await page.getByRole("link", { name: "Printer profile" }).click();
		assert.equal(await page.getByLabel("Printer model").inputValue(), "Bambu Lab A1 mini 0.4 nozzle");
		assert.equal(await page.getByLabel("Filament").inputValue(), "PETG");
		await page.getByRole("link", { name: "Back" }).click();
		await page.waitForURL(origin + "/chat");
		const desktop = await page.getByRole("link", { name: "Download for Mac" }).getAttribute("href");
		assert.equal(desktop, "https://github.com/peelar/brozzle/releases/latest/download/brozzle-macos-arm64.zip");
		await page.getByRole("link", { name: "Continue in browser" }).click();
		await page.waitForURL(origin + "/open");
		await page.getByRole("button", { name: "Try an editable key tag" }).click();
		await page.locator(".model-view canvas[data-triangles]").waitFor();
		await page.getByLabel("More length").click();
		await page.goto(origin + "/open");
		const [picker] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Choose a file" }).click()]);
		await picker.setFiles("../web/verify/fixtures/plate.json");
		await page.locator(".model-view canvas[data-triangles]").waitFor();
		await page.getByLabel("More span").click();
		await page.getByRole("button", { name: "Save" }).and(page.locator(":enabled")).click();
		await page.getByLabel("Name").fill("Worker plate");
		await page.locator(".popup").getByRole("button", { name: "Save" }).click();
		await page.waitForURL(/designs\/local-.*v=1/);
		await page.reload();
		await page.getByText("31 ×").waitFor();
		await page.getByRole("link", { name: "Slice", exact: true }).click();
		await page.getByRole("region", { name: "Slice a design" }).getByRole("button", { name: "Slice" }).click();
		await page.getByText("Bambu Lab A1 mini 0.4 nozzle", { exact: true }).waitFor();
		await page.getByText("AGPL-3.0-only").waitFor();
		assert.equal(await page.getByRole("button", { name: "Ask to print" }).count(), 0);
		const gcode = await page.getByRole("link", { name: "G-code" }).evaluate(async link => (await fetch(link.href)).text());
		assert.ok(/^; printer_model = Bambu Lab A1 mini$/m.test(gcode));
		assert.ok(/^; filament_type = PETG$/m.test(gcode));
		await page.getByRole("link", { name: "Open a design" }).click();
		await page.waitForURL(origin + "/open");
		await page.goto(origin + "/chat");
		await page.getByRole("link", { name: "Continue in browser" }).click();
		await page.waitForURL(origin + "/designs");
		await page.getByText("Worker plate", { exact: true }).waitFor();
		assert.deepEqual(errors, []);
		console.log("Browser CAD, save, reload and slicing passed in workerd");
	} finally { await browser.close(); }
} finally { await mf.dispose(); }

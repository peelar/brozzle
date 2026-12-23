// The one test a deploy waits for. The site once had accounts, each with its own library in the visitor's browser.
// Their designs move into the one library and the old one is deleted, so a broken move loses them for good.
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { serve } from "./serve.mjs";

const fixture = (name) => readFile("../web/verify/fixtures/" + name);
const source = JSON.parse(await fixture("plate.json"));
const stl = [...(await fixture("block.stl"))];
const design = (id, name, width) => ({
	id,
	name,
	kind: "one-off",
	versions: [{ number: 1, note: "", createdAt: "2026-12-01T10:00:00.000Z", size: [width, 20, 10], source, picture: null }],
});
const account = "brozzle-" + "ab".repeat(32);

const mf = await serve();
try {
	const origin = (await mf.ready).origin;
	const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
	try {
		const page = await browser.newPage();
		// A page of the same origin without the app, so nothing moves before both libraries are there.
		await page.route(origin + "/empty", (route) => route.fulfill({ contentType: "text/html", body: "" }));
		await page.goto(origin + "/empty");
		await page.evaluate(
			async ({ libraries, stl }) => {
				for (const [name, design] of libraries) {
					design.versions[0].stl = new Uint8Array(stl);
					await new Promise((resolve, reject) => {
						const request = indexedDB.open(name, 1);
						request.onupgradeneeded = () => request.result.createObjectStore("designs", { keyPath: "id" });
						request.onerror = () => reject(request.error);
						request.onsuccess = () => {
							const transaction = request.result.transaction("designs", "readwrite");
							transaction.objectStore("designs").put(design);
							transaction.onabort = () => reject(transaction.error);
							transaction.oncomplete = () => {
								request.result.close();
								resolve();
							};
						};
					});
				}
			},
			{
				libraries: [
					["brozzle", design("local-kept", "Kept plate", 41)],
					[account, design("local-moved", "Moved plate", 31)],
				],
				stl,
			},
		);
		await page.goto(origin + "/designs/local-moved?v=1");
		await page.getByText("31 ×").waitFor();
		await page.waitForFunction(async (account) => !(await indexedDB.databases()).some(({ name }) => name === account), account);
		await page.reload();
		await page.getByText("31 ×").waitFor();
		await page.goto(origin + "/designs/local-kept?v=1");
		await page.getByText("41 ×").waitFor();
		console.log("Designs from an old account's library moved into the one library");
	} finally {
		await browser.close();
	}
} finally {
	await mf.dispose();
}

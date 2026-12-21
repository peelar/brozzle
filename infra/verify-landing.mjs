import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stl } from "./landing/cup.js";

// Every directed edge has one reverse edge, including the floor and lip.
function checkMesh(bytes) {
	const view = new DataView(bytes);
	assert.equal(bytes.byteLength, 84 + view.getUint32(80, true) * 50);
	const edges = new Set();
	for (let offset = 84; offset < bytes.byteLength; offset += 50) {
		const vertices = [0, 1, 2].map((n) => [0, 1, 2].map((k) => view.getFloat32(offset + 12 + n * 12 + k * 4, true)).join(","));
		for (let i = 0; i < 3; i++) {
			const a = vertices[i],
				b = vertices[(i + 1) % 3];
			assert.notEqual(a, b);
			assert.ok(!edges.has(a + "/" + b));
			if (!edges.delete(b + "/" + a)) edges.add(a + "/" + b);
		}
	}
	assert.equal(edges.size, 0);
}
export async function verifyLanding(browser, origin) {
	for (const twist of [0, 65, 120]) checkMesh(stl(twist));
	const desktop = await browser.newPage({ permissions: ["clipboard-write", "clipboard-read"] });
	desktop.setDefaultTimeout(7500);
	await desktop.goto(origin);
	assert.match(await desktop.getByRole("link", { name: "Install on Linux" }).getAttribute("href"), /\/docs\/server\.md$/);
	await desktop.getByRole("button", { name: "Install on Mac" }).click();
	const installer = desktop.getByRole("dialog", { name: "Install Brozzle" });
	await installer.getByRole("button", { name: "Copy command" }).click();
	await installer.getByText("Copied").waitFor();
	assert.equal(
		await desktop.evaluate(() => navigator.clipboard.readText()),
		"curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/desktop/install.sh | sh",
	);
	await desktop.keyboard.press("Escape");
	await installer.waitFor({ state: "hidden" });
	const model = (page) => page.locator(".cup").evaluate((canvas) => canvas.toDataURL());
	const cup = await model(desktop);
	await desktop.mouse.wheel(0, 650);
	await desktop.waitForFunction(() => getComputedStyle(document.querySelector(".labels")).opacity === "1");
	assert.ok(
		await desktop.locator(".parts use").evaluateAll((parts) => parts.every((part) => part.getBBox().width > 0 && getComputedStyle(part).opacity === "1")),
	);
	assert.notEqual(await model(desktop), cup);
	for (const [index, title] of ["Plan the project", "Design the base", "Slice and print", "Watch the print"].entries()) {
		if (index) await desktop.mouse.wheel(0, 250);
		await desktop.locator('.thread [aria-current="step"]').getByText(title).waitFor();
		assert.deepEqual(
			await desktop
				.locator(".thread li")
				.evaluateAll((items) => items.filter((item) => getComputedStyle(item).opacity !== "0").map((item) => item.querySelector("b").textContent)),
			[title],
		);
	}
	const finishProject = async (page) => {
		const shade = await model(page);
		await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
		await page.waitForFunction(() => getComputedStyle(document.querySelector(".light")).opacity === "1");
		assert.equal(await model(page), shade);
		assert.ok(
			await page
				.locator(".cable, #result-title")
				.evaluateAll((elements) => elements.length === 2 && elements.every((element) => getComputedStyle(element).opacity === "1")),
		);
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		await page.getByRole("link", { name: "Back to top" }).click();
		await page.waitForFunction(() => scrollY === 0 && getComputedStyle(document.querySelector(".plate")).opacity === "1");
	};
	await finishProject(desktop);
	assert.equal(await model(desktop), cup);
	await desktop.close();

	const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
	phone.setDefaultTimeout(7500);
	const errors = [];
	phone.on("pageerror", (e) => errors.push(e.message));
	await phone.goto(origin);
	await phone.getByText("scan the code with this phone").waitFor();
	assert.equal(await phone.getByText("Install on Mac").isVisible(), false);
	assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await phone.emulateMedia({ reducedMotion: "reduce" });
	await phone.evaluate(() => scrollTo(0, 420));
	await phone.waitForFunction(() => getComputedStyle(document.querySelector(".labels")).opacity === "1");
	const original = await model(phone);
	await phone.locator("#twist").fill("45");
	await phone.getByText("45°").waitFor();
	assert.notEqual(await model(phone), original);
	const downloaded = phone.waitForEvent("download");
	await phone.locator("#stl").click();
	const file = await downloaded;
	assert.equal(file.suggestedFilename(), "brozzle-cup-45.stl");
	assert.deepEqual(await readFile(await file.path()), Buffer.from(stl(45)));
	await finishProject(phone);
	assert.equal(await phone.locator("#twist").inputValue(), "45");
	const chooseServer = async () => {
		assert.equal(await phone.locator(".shell").count(), 0);
		await phone.getByText("scan the code with this phone").waitFor();
		assert.equal(await phone.getByText("Connect to your studio").isVisible(), false);
		assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	};
	await phone.getByRole("link", { name: "Connect to your studio" }).click();
	await phone.waitForURL(origin + "/chat");
	await phone.getByRole("heading", { name: "Get started", exact: true }).waitFor();
	await chooseServer();
	await phone.getByRole("link", { name: "Open a design file" }).click();
	await phone.getByRole("button", { name: "Try an editable key tag" }).waitFor();
	await phone.goto(origin + "/chat");
	await phone.locator(".onboarding").waitFor();
	await chooseServer();
	assert.deepEqual(errors, []);
	await phone.close();
	console.log("Landing, STL geometry and the phone's Get started passed");
}

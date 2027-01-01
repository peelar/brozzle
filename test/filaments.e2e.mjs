// A manufacturer's filament profile, from the file to a job that waits for approval: the real studio and slicer, and the printer simulator.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch } from "../web/test/browser/launch.ts";
import { access, signInOwner } from "./access.ts";
import { createPrinter } from "./printer.ts";

const proof = process.env.BROZZLE_FILAMENT_PROOF;
const acme = {
	name: "Acme Silk @BBL A1M",
	from: "User",
	inherits: "",
	filament_id: "ACME01",
	filament_type: ["PLA"],
	filament_vendor: ["Acme"],
	nozzle_temperature: ["231"],
	nozzle_temperature_initial_layer: ["233"],
	filament_max_volumetric_speed: ["7.5"],
	filament_flow_ratio: ["0.93"],
	compatible_printers: ["Bambu Lab A1 mini 0.4 nozzle"],
};

test("add a manufacturer's filament profile and slice with it", { timeout: 180000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "brozzle-filaments-"));
	let browser, printer, server;
	t.after(async () => {
		await browser?.close();
		if (server && server.exitCode === null && server.signalCode === null) {
			const exited = once(server, "exit");
			server.kill();
			await exited;
		}
		await printer?.close();
		rmSync(data, { recursive: true, force: true });
	});
	printer = await createPrinter("03000A000000006");
	printer.report.ams.ams[0].tray[0] = { id: "0", tray_type: "PLA", tray_info_idx: "GFL03", tray_color: "FF0000FF" };
	browser = await launch();
	server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { ...process.env, DATA_DIR: data, PORT: "0", BROZZLE_DESKTOP: "1", POLL_MS: "100", COHERE_HELPER: "" },
	});
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const { cookie, workspace } = await signInOwner(server, origin);
	const folder = join(data, "workspaces", workspace);
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "Workshop", ...printer.address }] }));
	assert.ok((await access(origin, "/api/connection", {}, cookie)).ok);
	const source = JSON.parse(readFileSync(new URL("../web/verify/fixtures/plate.json", import.meta.url), "utf8"));
	const save = { name: "Mounting plate", kind: "one-off", design: null, base: null, source, request: crypto.randomUUID(), note: "" };
	const saved = await access(origin, "/api/designs", save, cookie);
	assert.ok(saved.ok, await saved.text());

	const [name, value] = cookie.split(";")[0].split("=");
	for (const { device, ...options } of [
		{ device: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
		{ device: "desktop", viewport: { width: 1280, height: 860 } },
	]) {
		const context = await browser.newContext({ ...options, ...(proof && { recordVideo: { dir: proof, size: options.viewport } }) });
		await context.addCookies([{ url: origin, name, value }]);
		const page = await context.newPage();
		page.setDefaultTimeout(12000);
		const button = (name) => page.getByRole("button", { name, exact: true });
		const shot = async (step) => {
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), step);
			if (proof && (await section.isVisible()) && step !== "7-remove")
				await section.screenshot({ path: join(proof, `${device}-section-${step}.png`), animations: "disabled" });
			if (proof) await page.screenshot({ path: join(proof, `${device}-${step}.png`), fullPage: true, animations: "disabled" });
		};

		await page.goto(origin + "/printer");
		const section = page.getByRole("region", { name: "Filament profiles" });
		const add = async (content) => {
			const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button("Import profile").click()]);
			await chooser.setFiles({ name: "acme.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(content)) });
		};
		const pla = section.getByRole("combobox", { name: "PLA", exact: true });
		const selected = (field) => field.evaluate((select) => select.selectedOptions[0].textContent);
		assert.equal(await selected(pla), "Bambu PLA Basic");
		const setDefault = async (label) => {
			await pla.selectOption({ label });
			await section.getByText("Default saved.").waitFor();
			await page.reload();
			assert.equal(await selected(pla), label);
		};
		await shot("1-none");
		await add({ ...acme, nozzle_temperature: ["2310"] });
		await section.getByRole("alert").getByText("outside 150 to 350").waitFor();
		await shot("2-refused");
		await add(acme);
		await section.getByText("Acme Silk @BBL A1M added.").waitFor();
		await section.getByText("PLA · A1 mini").waitFor();
		assert.equal(await section.getByRole("alert").count(), 0);
		await shot("3-added");

		await add({ ...acme, name: "Acme Carbon @BBL A1M", filament_id: "ACME02", filament_type: ["PLA-CF"] });
		await section.getByText("PLA-CF · A1 mini").waitFor();
		await page.goto(origin + "/slicing?design=mounting-plate&v=1");
		const profile = page.getByRole("combobox", { name: "Filament profile" });
		await profile.waitFor();
		const chosen = () => profile.evaluate((select) => select.selectedOptions[0].textContent);
		// Bambu's own, whatever spool is loaded.
		assert.equal(await chosen(), "Bambu PLA Basic");
		await shot("4-default");
		await button("PETG").click();
		assert.equal(await chosen(), "Bambu PETG Basic");
		await button("PLA").click();
		await page.goto(origin + "/printer");
		await setDefault("eSUN PLA+");
		await shot("4-esun");
		await page.goto(origin + "/slicing?design=mounting-plate&v=1");
		assert.equal(await chosen(), "eSUN PLA+");
		await profile.selectOption({ label: "Bambu PLA Basic" });
		await page.reload();
		assert.equal(await chosen(), "eSUN PLA+");
		await page.goto(origin + "/printer");
		await setDefault("Acme Silk");
		await page.goto(origin + "/slicing?design=mounting-plate&v=1");
		assert.equal(await chosen(), "Acme Silk");
		await shot("5-picked");
		// Only the usual four materials have a button of their own, so the added profile brings this one.
		await button("PLA-CF").click();
		assert.equal(await chosen(), "Acme Carbon");
		await shot("5-material");
		await button("PLA").click();
		assert.equal(await chosen(), "Acme Silk");
		await button("Slice").click();
		await button("Add to queue").waitFor({ timeout: 60000 });
		await page.getByText("Acme Silk @BBL A1M", { exact: true }).waitFor();
		await shot("6-sliced");
		const gcode = await page.request.get(await page.getByRole("link", { name: /G-code/ }).evaluate((link) => link.href));
		const text = await gcode.text();
		assert.match(text, /^; nozzle_temperature = 231$/m);
		assert.match(text, /^; filament_max_volumetric_speed = 7\.5$/m);
		await button("Add to queue").click();
		await button("Review print").first().waitFor();

		await page.goto(origin + "/printer");
		await button("Remove Acme Silk @BBL A1M").click();
		await page.getByRole("alertdialog").getByText("no longer offered").waitFor();
		await shot("7-remove");
		await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
		await section.getByText("PLA · A1 mini").waitFor({ state: "detached" });
		assert.equal(await selected(pla), "Bambu PLA Basic");
		await button("Remove Acme Carbon @BBL A1M").click();
		await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
		await section.getByText("PLA-CF · A1 mini").waitFor({ state: "detached" });

		// Materials of many added profiles wrap instead of running off a phone.
		const many = ["PLA-CF", "PETG-CF", "PLA-AERO", "TPU-AMS", "PCTG", "PHA"];
		for (const type of many) {
			await add({ ...acme, name: `Acme ${type}`, filament_type: [type] });
			await section.getByText(`${type} · A1 mini`).waitFor();
		}
		await page.goto(origin + "/slicing?design=mounting-plate&v=1");
		await button("PLA-AERO").click();
		const group = page.getByRole("group", { name: "Filament", exact: true });
		assert.ok(await group.evaluate((element) => element.scrollWidth <= element.clientWidth && element.getBoundingClientRect().right <= innerWidth));
		await shot("8-many");
		for (const type of many) assert.ok((await access(origin, "/api/filaments/remove", { name: `Acme ${type}` }, cookie)).ok);
		await context.close();
	}
	assert.equal(printer.starts.length, 0);
	assert.equal(printer.files.size, 0);
});

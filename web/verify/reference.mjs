// The full editor provides an independent reference for the headless engine.
export async function reference(page) {
	await page.evaluate(() => {
		const frame = document.createElement("iframe");
		frame.width = "375";
		frame.height = "800";
		frame.src = "/engines/solidcraft/index.html?embed=editor&webgl";
		document.body.append(frame);
	});
	await page.waitForFunction(() => window.frames[0]?.solidcraft?.request !== undefined, null, { timeout: 60000 });
	return page.evaluate(async () => {
		const frame = window.frames[0];
		const ready = frame.performance.now();
		const a = frame.solidcraft;
		const text = await (await fetch("/plate.json")).text();
		const start = performance.now();
		await a.request("document.import", { text, name: "Plate" });
		const open = performance.now() - start;
		const samples = [];
		for (let i = 0; i < 21; i++) {
			const span = 31 + (i % 5);
			const begin = performance.now();
			await a.execute("parameters.change", { name: "span", expression: span + " mm" });
			const changed = performance.now();
			const stl = await a.execute("file.export", { path: "/upload/plate.stl" });
			const end = performance.now();
			const { bodies } = await a.inspect({ measure: true });
			const expected = span * 200 - Math.PI * 90;
			if (!(stl.bytes > 84 && bodies.length === 1 && bodies[0].closed && Math.abs(bodies[0].volume_mm3 - expected) < 0.1)) {
				throw Error("Invalid reference plate at span " + span);
			}
			if (i) samples.push({ edit: changed - begin, export: end - changed, total: end - begin });
		}
		return { ready, open, samples, errors: [] };
	});
}

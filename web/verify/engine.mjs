// Run in a browser worker. Time real WASM work, excluding the independent geometry checks.
import { checkMesh } from "./geometry.mjs";

async function run() {
	const start = performance.now();
	const { default: init, Design } = await import("/engines/cad/brozzle_cad.js");
	await init();
	const ready = performance.now() - start;
	const samples = [];
	const files = {};
	const errors = [];
	for (const file of ["block.sc", "plate.json", "block.step", "block.stp", "block.stl", "block.3mf"]) {
		const response = await fetch("./" + file);
		if (!response.ok) throw Error("Missing fixture " + file);
		const bytes = new Uint8Array(await response.arrayBuffer());
		const plate = file === "plate.json";
		let design;
		try {
			const open = performance.now();
			design = new Design(bytes, file);
			const opened = performance.now();
			const stl = design.stl();
			const exported = performance.now();
			const geometry = checkMesh(stl, 30, plate);
			files[file] = { open: opened - open, export: exported - opened, ...geometry };
			const saved = design.source();
			design.free();
			design = undefined;
			design = new Design(saved, "saved.json");
			checkMesh(design.stl(), 30, plate);
			if (!plate && file !== "block.sc") continue;
			for (let i = 0; i < (plate ? 21 : 1); i++) {
				const span = 31 + (i % 5);
				const begin = performance.now();
				design.change(JSON.stringify({ span: span + " mm" }));
				const changed = performance.now();
				const output = design.stl();
				const end = performance.now();
				if (JSON.parse(design.problems()).length) throw Error(design.problems());
				checkMesh(output, span, plate);
				if (i > 0) samples.push({ edit: changed - begin, export: end - changed, total: end - begin });
			}
			const copy = new Design(design.source(), "edited.json");
			try {
				checkMesh(copy.stl(), 31, plate);
			} finally {
				copy.free();
			}
		} catch (error) {
			errors.push(file + ": " + error.message);
		} finally {
			design?.free();
		}
	}
	return { ready, files, samples, errors };
}

run().then(
	(report) => postMessage(report),
	(error) => postMessage({ fatal: String(error) }),
);

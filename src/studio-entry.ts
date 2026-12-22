// Unified entrypoint for `bun compile --no-aot` (keeps JSC's WASM JIT for the slicer): serves the studio, dispatches internal workers,
// runs the `brozzle` CLI (`--brozzle-cli`), and runs the Mac updater (`--brozzle-update`).
const mode = process.argv[2];

if (mode === "--brozzle-worker=workspace") {
	// pi-ai loads OAuth modules by filename in development. Standalone builds must embed them.
	const { registerBunOAuthFlows } = await import("@earendil-works/pi-ai/bun-oauth");
	registerBunOAuthFlows();
	await import("./workspace.ts");
} else if (mode === "--brozzle-worker=sandbox") {
	await import("./sandbox.ts");
} else if (mode === "--brozzle-worker=slicer") {
	await import("./slicer-process.ts");
} else if (mode === "--brozzle-cli") {
	process.argv.splice(2, 1);
	await import("../scripts/brozzle.ts");
} else if (mode === "--brozzle-update") {
	const dir = process.argv[3];
	if (!dir) throw new Error("Missing updater state directory.");
	const { runUpdater } = await import("../desktop/update.mjs");
	await runUpdater(dir);
} else {
	await import("./server.ts");
}

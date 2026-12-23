// Runs the built Worker locally in workerd.
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "rolldown";

export async function serve() {
	const { output } = await build({ input: "worker.ts", write: false, output: { format: "esm" } });
	return new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: output[0].code,
			compatibilityDate: "2026-11-17",
			assets: { directory: "./public", binding: "ASSETS", run_worker_first: true, routerConfig: { has_user_worker: true } },
		}),
	);
}

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
	"Brozzle",
	{ providers: Cloudflare.providers(), state: Alchemy.localState() },
	Effect.gen(function* () {
		const studio = yield* Cloudflare.Worker("Studio", {
			name: "brozzle-studio",
			main: "./worker.ts",
			compatibility: { date: "2026-11-17" },
			assets: { directory: "./public", runWorkerFirst: true, htmlHandling: "none" },
		});
		return { url: studio.url };
	}),
);

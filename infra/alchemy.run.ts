import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

const domain = process.env.STUDIO_DOMAIN?.trim() || undefined;

export default Alchemy.Stack(
	"Brozzle",
	{ providers: Cloudflare.providers(), state: Alchemy.localState() },
	Effect.gen(function* () {
		const studio = yield* Cloudflare.Worker("Studio", {
			name: "brozzle-studio",
			env: { ACCOUNTS: Cloudflare.DurableObject("Accounts", { storage: "sqlite" }) },
			main: "./worker.ts",
			...(domain ? { domain } : {}),
			compatibility: { date: "2026-11-17" },
			assets: { directory: "./public", runWorkerFirst: true, htmlHandling: "none" },
		});
		return { url: studio.url };
	}),
);

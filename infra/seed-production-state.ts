import { isDeepStrictEqual } from "node:util";
import * as Alchemist from "alchemy/Alchemist";
import * as Effect from "effect/Effect";

const stage = { stack: "Brozzle", stage: "prod" };
const worker = { ...stage, fqn: "Studio" };

// Copy the existing Worker identity and stack output. The account data stays in its Durable Object.
await Effect.runPromise(Effect.gen(function* () {
	const local = yield* Alchemist.State.store({ type: "local" });
	const source = yield* local.get(worker);
	const output = yield* local.getOutput(stage);
	if (!source || !("resourceType" in source) || source.resourceType !== "Cloudflare.Worker" ||
		(source.status !== "created" && source.status !== "updated") || !output ||
		!isDeepStrictEqual(yield* local.list(stage), [worker.fqn])) {
		throw new Error("Run this from the checkout holding the deployed Brozzle production state.");
	}
	const shared = yield* Alchemist.State.store({ type: "provider", backend: "cloudflare", name: "brozzle-deploy-state", profile: "brozzle" });
	const existing = yield* shared.get(worker);
	if (existing && !isDeepStrictEqual(existing, source)) {
		throw new Error("Shared production state already differs from the local deployment state.");
	}
	const existingOutput = yield* shared.getOutput(stage);
	if (existingOutput !== undefined && !isDeepStrictEqual(existingOutput, output)) {
		throw new Error("Shared production state already has a different stack output.");
	}
	if (!existing) yield* shared.set({ ...worker, value: source });
	if (existingOutput === undefined) yield* shared.setOutput({ ...stage, value: output });
	console.log("Brozzle/prod state is available in brozzle-deploy-state.");
}).pipe(Effect.provide(Alchemist.layer()), Effect.scoped));

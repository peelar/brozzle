import assert from "node:assert/strict";
import { it } from "node:test";
import { Effect } from "effect";
import { discover, Discovery } from "../src/discovery.ts";

it("a missing status and unknown slicer do not hide the other printers", async () => {
	const printers = [
		{ id: 7, model: null, name: "First" },
		{ id: 2, model: "P1S", name: "Second" },
	];
	const result = await Effect.runPromise(
		discover.pipe(
			Effect.provideService(Discovery, {
				printers: Effect.succeed(printers),
				status: (id) =>
					id === 7 ? Effect.fail("offline") : Effect.succeed({ state: "busy", job: { name: "hook-v1", paused: false, progress: 40, minutesLeft: 25 } }),
				slicer: Effect.fail("unreachable"),
			}),
		),
	);
	assert.deepEqual(result, {
		printers: [
			{ ...printers[0], state: "offline" },
			{ ...printers[1], state: "busy", job: { name: "hook-v1", paused: false, progress: 40, minutesLeft: 25 } },
		],
		slicer: null,
	});
});

it("a rejected printer list cancels the slicer probe and preserves the reason", async () => {
	const denied = new Error("denied");
	const started = Promise.withResolvers<void>();
	let cancelled = false;
	const check = discover.pipe(
		Effect.provideService(Discovery, {
			printers: Effect.promise(() => started.promise).pipe(Effect.andThen(Effect.fail(denied))),
			status: () => assert.fail("no printers to check"),
			slicer: Effect.promise(
				(signal) =>
					new Promise<boolean>(() => {
						signal.addEventListener("abort", () => {
							cancelled = true;
						});
						started.resolve();
					}),
			),
		}),
	);
	await assert.rejects(Effect.runPromise(check), (error) => error === denied);
	assert.ok(cancelled);
});

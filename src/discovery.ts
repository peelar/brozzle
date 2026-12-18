import { Context, Effect } from "effect";
import type { Printer } from "./api.ts";

export class Discovery extends Context.Service<
	Discovery,
	{
		printers: Effect.Effect<Omit<Printer, "state" | "job" | "problem">[], unknown>;
		status: (id: number) => Effect.Effect<Pick<Printer, "state" | "job">, unknown>;
		slicer: Effect.Effect<boolean, unknown>;
	}
>()("brozzle/Discovery") {}

export const discover = Effect.gen(function* () {
	const read = yield* Discovery;
	// A failed list invalidates the check. One missing status must not hide the other printers.
	const printers = Effect.gen(function* () {
		const found = yield* read.printers;
		return yield* Effect.forEach(
			found,
			(printer) =>
				read.status(printer.id).pipe(
					Effect.orElseSucceed((): Pick<Printer, "state"> => ({ state: "offline" })),
					Effect.map((status) => ({ ...printer, ...status })),
				),
			{ concurrency: "unbounded" },
		);
	});
	const slicer = read.slicer.pipe(Effect.orElseSucceed(() => null));
	return yield* Effect.all({ printers, slicer }, { concurrency: 2 });
});

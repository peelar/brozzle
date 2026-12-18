import { Context, Effect } from "effect";
import type { Printer } from "./api.ts";

/** The discovery program can observe printers and the slicer, never command them. */
export class Discovery extends Context.Service<
	Discovery,
	{
		printers: Effect.Effect<Omit<Printer, "state" | "problem">[], unknown>;
		status: (id: number) => Effect.Effect<Printer["state"], unknown>;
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
					Effect.orElseSucceed(() => "offline" as const),
					Effect.map((state) => ({ ...printer, state })),
				),
			{ concurrency: "unbounded" },
		);
	});
	const slicer = read.slicer.pipe(Effect.orElseSucceed(() => null));
	return yield* Effect.all({ printers, slicer }, { concurrency: 2 });
});

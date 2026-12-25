import { Effect, Queue, Schema, Stream } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { PurchasedPart } from "../../src/api.ts";
import { type checkAssembly, drawn, placesOf } from "../../src/assembly.ts";
import { loadReferences } from "./reference-import.ts";
import { wire } from "./studio.ts";
import { Icon } from "./ui.ts";

type Report = ReturnType<typeof checkAssembly>;
const palette = ["#32b599", "#608de3", "#f38c46", "#b487dd", "#8cb82a"];
/** What the viewer draws. The shapes of a part at all its places go by one name, and are shown and hidden together. */
const layers = (parts: PurchasedPart[]) =>
	parts.flatMap(({ name, reference }, index) =>
		reference
			? placesOf(reference).flatMap((place) => {
					const { solids, access, ports } = drawn(reference, place);
					return [
						...solids.map((shape) => ({ shape, color: palette[index % palette.length]!, name, access: false })),
						...(access ? [{ shape: access, color: "#e34783", name: name + " · space to unplug", access: true }] : []),
						...ports.map((port) => ({ shape: port.shape, color: "#e34783", name: port.name, access: true })),
					];
				})
			: [],
	);
/** The legend: the print, then each name once, with the viewer's layers that go by it. */
function legend(overlays: ReturnType<typeof layers>) {
	const entries = new Map([["print", { name: "Print", color: "var(--accent)", indexes: [0] }]]);
	for (const [i, { name, color }] of overlays.entries()) {
		const key = color + name;
		const entry = entries.get(key) ?? { name, color, indexes: [] };
		entry.indexes.push(i + 1);
		entries.set(key, entry);
	}
	return [...entries.values()];
}

const Message = UiSchema.TaggedEnum({
	Loaded: { bytes: wire<Uint8Array>() },
	Failed: {},
	Preview: { missing: Schema.NullOr(Schema.Array(Schema.String)) },
	Reset: {},
	Toggle: { indexes: Schema.Array(Schema.Number) },
});
const Load = Command.make("LoadAssembly", { args: { stl: Schema.String } }, ({ stl }) =>
	Effect.tryPromise(async (signal) => {
		const response = await fetch(stl, { signal });
		if (!response.ok) throw new Error();
		return new Uint8Array(await response.arrayBuffer());
	}).pipe(Effect.match({ onSuccess: (bytes) => Message.Loaded({ bytes }), onFailure: () => Message.Failed() })),
);

async function check(stl: Uint8Array, parts: PurchasedPart[], signal: AbortSignal) {
	const worker = new Worker(new URL("./assembly.worker.ts", import.meta.url), { type: "module" });
	try {
		return await new Promise<Report>((resolve, reject) => {
			signal.addEventListener("abort", reject, { once: true });
			worker.onerror = reject;
			worker.onmessage = ({ data }) => resolve(data);
			worker.postMessage({ stl, parts });
		});
	} finally {
		worker.terminate();
	}
}

// Only the viewer gets the references. The stored STL and the slicer never receive a merged mesh.
const ShowAssembly = Mount.makeStream(
	"ShowAssembly",
	{
		args: { bytes: wire<Uint8Array>(), overlays: wire<ReturnType<typeof layers>>(), hidden: Schema.Array(Schema.Number), reset: Schema.Number },
	},
	(canvas: HTMLCanvasElement, { bytes, overlays }, changes) =>
		Stream.callback<string[] | null>((queue) =>
			Effect.gen(function* () {
				const models = overlays.filter((layer) => layer.shape.mesh);
				const [{ createViewer }, files] = yield* Effect.tryPromise((signal) =>
					Promise.all([
						import("./viewer.ts"),
						loadReferences(
							models.map((model) => model.shape),
							signal,
						),
					]),
				);
				const viewer = yield* Effect.acquireRelease(
					Effect.try(() => createViewer(canvas, overlays, files)),
					(viewer) => Effect.sync(() => viewer.close()),
				);
				yield* Effect.try(() => viewer.show(bytes, true));
				Queue.offerUnsafe(queue, [...new Set(models.filter((layer) => !files.has(layer.shape.mesh!)).map((layer) => layer.name))]);
				let last = 0;
				let previous: readonly number[] = [];
				yield* Stream.runForEach(changes, ({ hidden, reset }) =>
					Effect.sync(() => {
						if (last !== reset) viewer.fit();
						last = reset;
						for (const i of previous) if (!hidden.includes(i)) viewer.setVisible(i, true);
						for (const i of hidden) if (!previous.includes(i)) viewer.setVisible(i, false);
						previous = hidden;
					}),
				);
			}).pipe(Effect.catch(() => Effect.sync(() => Queue.offerUnsafe(queue, null)))),
		),
);

/**
 * One design with its bought parts in place, and what the check found. All but the model shows at once: a page that got
 * shorter while it loads would scroll away from the design that was just chosen, and Safari doesn't scroll back.
 */
const Assembly = Html.component({
	name: "Assembly",
	props: Schema.Struct({
		stl: Schema.String,
		parts: wire<PurchasedPart[]>(),
		/** Undefined until the check is done, and null when it couldn't be done. */
		report: wire<Report | null | undefined>(),
	}),
	model: Schema.Struct({
		bytes: Schema.NullOr(wire<Uint8Array>()),
		failed: Schema.Boolean,
		preview: Schema.NullOr(Schema.Boolean),
		missing: Schema.Array(Schema.String),
		hidden: Schema.Array(Schema.Number),
		reset: Schema.Number,
	}),
	message: Message,
	restore: false,
}).make({
	init: ($) => $.set({ bytes: null, failed: false, preview: null, missing: [], hidden: [], reset: 0 }).run(Load.make({ stl: $.props.stl })),
	update: {
		Loaded: ($, { bytes }) => $.evolve({ bytes }),
		Failed: ($) => $.evolve({ failed: true }),
		Preview: ($, { missing }) => $.evolve({ preview: missing !== null, missing: missing ?? [] }),
		Reset: ($) => $.evolve({ reset: $.model.reset + 1 }),
		Toggle: ($, { indexes }) => {
			const { hidden } = $.model;
			return $.evolve({ hidden: hidden.includes(indexes[0]!) ? hidden.filter((i) => !indexes.includes(i)) : [...hidden, ...indexes] });
		},
	},
	view: (h, { bytes, failed, preview, missing, hidden, reset }) => {
		const { parts, report } = h.props;
		const overlays = layers(parts);
		const imports = overlays.filter((layer) => layer.shape.mesh).length;
		return h.div.class("project-analysis").children(
			h.div.children(
				h.div.class("project-scene").children(
					!failed &&
						h.div.class("reference-view").children(
							h.div.class("model-view").children(
								bytes &&
									h.canvas
										.attrs({
											role: "img",
											"aria-label": "Assembly",
											"data-failed": preview === false ? "" : undefined,
											"data-imports": preview ? String(imports - missing.length) : undefined,
										})
										.on("dblclick", () => Message.Reset())
										.onMount(ShowAssembly({ bytes, overlays, hidden, reset }).pipe(Mount.map((missing) => Message.Preview({ missing })))),
								h.p.class("model-view-failed").children("This browser can’t show 3D."),
								bytes &&
									preview !== false &&
									h.button
										.class("text-button")
										.attr("type", "button")
										.on("click", () => Message.Reset())
										.children("Reset view"),
							),
							h.div.class("reference-legend").children(
								preview !== false &&
									legend(overlays).map(({ name, color, indexes }, index) =>
										h.button
											.key(String(index))
											.style({ "--swatch": color })
											.attrs({ type: "button", "aria-pressed": hidden.includes(indexes[0]!) ? "false" : "true" })
											.disabled(!preview)
											.on("click", () => Message.Toggle({ indexes }))
											.children(name),
									),
							),
							imports > 0 && h.p.class("meta").children("Parts from a STEP file are checked as plain boxes with the holes you entered."),
							missing.length > 0 && h.p.class("note-error").children(`Shown as a box, because the STEP file couldn’t be loaded: ${missing.join(", ")}.`),
						),
				),
				h.p.class("meta").children("Bought parts are never printed."),
			),
			h.div.children(
				h.h3("Results"),
				h.div
					.class("project-report")
					.attr("role", "status")
					.children(
						failed || report === null
							? "Couldn’t finish the fit check. Reload to try again."
							: !report
								? "Checking the fit…"
								: report.map(({ part, status, detail }, i) =>
										h.div
											.key(String(i))
											.class("finding")
											.children(
												h.div.children(
													h.strong(parts.find((p) => p.id === part)?.name ?? "Part"),
													h.span.class("check-label", "check-" + status).children({ pass: "Passed", warning: "Review", unknown: "Incomplete" }[status]),
												),
												h.p(detail),
											),
									),
					),
			),
		);
	},
});

/** One design with the bought parts that sit in it. */
const Fit = Schema.Struct({ label: Schema.String, pin: Schema.String, current: Schema.Boolean, stl: Schema.String, parts: wire<PurchasedPart[]>() });
/** A design's report is null when the check couldn't be done. */
const Fold = UiSchema.TaggedEnum({ Inspected: { reports: wire<(Report | null)[]>() }, Toggled: {}, Shown: { pin: Schema.String } });
const FoldEvents = UiSchema.TaggedEnum({ Toggled: {}, Shown: { pin: Schema.String } });
const Inspect = Command.make("InspectAssembly", { args: { fits: Schema.Array(Fit) } }, ({ fits }) =>
	Effect.forEach(fits, ({ stl, parts }) =>
		Effect.tryPromise(async (signal) => {
			const response = await fetch(stl, { signal });
			if (!response.ok) throw new Error();
			return check(new Uint8Array(await response.arrayBuffer()), parts, signal);
		}).pipe(Effect.match({ onSuccess: (report): Report | null => report, onFailure: () => null })),
	).pipe(Effect.map((reports) => Fold.Inspected({ reports }))),
);

/**
 * What to look at before building, one line until it is opened: whether the bought parts have room in the designs they
 * sit in, and what else the page found. Opened, it shows the parts of one design in place.
 */
export const BuildWarnings = Html.component({
	name: "BuildWarnings",
	props: Schema.Struct({
		/** Each design with parts in it. All are checked, and the current one shows. */
		fits: Schema.Array(Fit),
		/** Whether the project has other designs, so that it has to say which one shows. */
		isNamed: Schema.Boolean,
		others: Schema.Array(Schema.String),
		/** The page keeps it, so that the line stays open when a part is moved and checked again. */
		open: Schema.Boolean,
	}),
	/** Undefined until the checks are done. */
	model: Schema.Struct({ reports: wire<(Report | null)[] | undefined>() }),
	message: Fold,
	events: FoldEvents,
	restore: false,
}).make({
	init: ($) => {
		const { fits } = $.props;
		const next = $.set({ reports: undefined });
		return fits.length ? next.run(Inspect.make({ fits })) : next;
	},
	update: {
		Inspected: ($, { reports }) => $.evolve({ reports }),
		Toggled: ($) => $.emit(FoldEvents.Toggled()),
		Shown: ($, { pin }) => $.emit(FoldEvents.Shown({ pin })),
	},
	view: (h, { reports }) => {
		const { fits, isNamed, others, open } = h.props;
		const counts = reports?.map((report) => (report ? report.filter(({ status }) => status !== "pass").length : 1)) ?? [];
		const count = counts.reduce((sum, one) => sum + one, others.length);
		const shown = fits.find(({ current }) => current);
		const section = h.section.class("project-fold");
		// Nothing to say, or not known yet: no line that would read "Warnings (0)".
		if (!count && (!fits.length || !reports)) return section.attr("hidden", "");
		return section.children(
			h.h2.children(
				h.button
					.class("text-button")
					.attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
					.on("click", () => Fold.Toggled())
					.children(count > 0 && Icon(h, "alert"), count ? `Warnings (${count})` : "Fit check", Icon(h, "next")),
			),
			open && others.length > 0 && h.ul.class("project-warnings").children(others.map((warning) => h.li.key(warning).children(warning))),
			open &&
				isNamed &&
				shown &&
				h.div
					.class("project-against")
					.attrs({ role: "group", "aria-label": "Parts in" })
					.children(
						fits.map(({ label, pin, current }, i) =>
							h.button
								.key(String(i))
								.attrs({ type: "button", "aria-pressed": current ? "true" : "false" })
								.on("click", () => Fold.Shown({ pin }))
								.children(counts[i] ? `${label} (${counts[i]})` : label),
						),
					),
			open && shown && Assembly(h, { key: shown.stl, props: { stl: shown.stl, parts: shown.parts, report: reports?.[fits.indexOf(shown)] } }),
		);
	},
});

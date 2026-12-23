import { Effect, Queue, Schema, Stream } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { PurchasedPart } from "../../src/api.ts";
import { accessBox, type checkAssembly } from "../../src/assembly.ts";
import { loadReferences } from "./reference-import.ts";
import { wire } from "./studio.ts";
import { Icon } from "./ui.ts";

type Report = ReturnType<typeof checkAssembly>;
const palette = ["#32b599", "#608de3", "#f38c46", "#b487dd", "#8cb82a"];
const layers = (parts: PurchasedPart[]) =>
	parts.flatMap(({ name, reference: shape }, index) => {
		if (!shape) return [];
		const path = accessBox(shape);
		return [
			{ shape, color: palette[index % palette.length]!, name, access: false },
			...(path ? [{ shape: path, color: "#e34783", name: name + " access", access: true }] : []),
		];
	});

const Message = UiSchema.TaggedEnum({
	Loaded: { bytes: wire<Uint8Array>() },
	Failed: {},
	Checked: { report: wire<Report>() },
	Preview: { missing: Schema.NullOr(Schema.Array(Schema.String)) },
	Reset: {},
	Toggle: { index: Schema.Number },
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
const Check = Command.make("CheckAssembly", { args: { stl: wire<Uint8Array>(), parts: wire<PurchasedPart[]>() } }, ({ stl, parts }) =>
	Effect.tryPromise((signal) => check(stl, parts, signal)).pipe(
		Effect.match({ onSuccess: (report) => Message.Checked({ report }), onFailure: () => Message.Failed() }),
	),
);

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
				Queue.offerUnsafe(
					queue,
					models.filter((layer) => !files.has(layer.shape.mesh!)).map((layer) => layer.name),
				);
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

const Assembly = Html.component({
	name: "Assembly",
	props: Schema.Struct({ stl: Schema.String, parts: wire<PurchasedPart[]>() }),
	model: Schema.Struct({
		bytes: Schema.NullOr(wire<Uint8Array>()),
		report: Schema.NullOr(wire<Report>()),
		failed: Schema.Boolean,
		preview: Schema.NullOr(Schema.Boolean),
		missing: Schema.Array(Schema.String),
		hidden: Schema.Array(Schema.Number),
		reset: Schema.Number,
	}),
	message: Message,
	restore: false,
}).make({
	init: ($) => $.set({ bytes: null, report: null, failed: false, preview: null, missing: [], hidden: [], reset: 0 }).run(Load.make({ stl: $.props.stl })),
	update: {
		Loaded: ($, { bytes }) => $.evolve({ bytes }).run(Check.make({ stl: bytes, parts: $.props.parts })),
		Failed: ($) => $.evolve({ failed: true }),
		Checked: ($, { report }) => $.evolve({ report }),
		Preview: ($, { missing }) => $.evolve({ preview: missing !== null, missing: missing ?? [] }),
		Reset: ($) => $.evolve({ reset: $.model.reset + 1 }),
		Toggle: ($, { index }) => {
			const { hidden } = $.model;
			return $.evolve({ hidden: hidden.includes(index) ? hidden.filter((i) => i !== index) : [...hidden, index] });
		},
	},
	view: (h, { bytes, report, failed, preview, missing, hidden, reset }) => {
		const { parts } = h.props;
		const overlays = layers(parts);
		const imports = overlays.filter((layer) => layer.shape.mesh).length;
		return h.div.class("project-analysis").children(
			h.div.children(
				h.div.class("project-scene").children(
					bytes &&
						h.div.class("reference-view").children(
							h.div.class("model-view").children(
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
								preview !== false &&
									h.button
										.class("text-button")
										.attr("type", "button")
										.on("click", () => Message.Reset())
										.children("Reset view"),
							),
							h.div.class("reference-legend").children(
								preview &&
									[{ name: "Print", color: "var(--accent)" }, ...overlays].map(({ name, color }, index) =>
										h.button
											.key(String(index))
											.style({ "--swatch": color })
											.attrs({ type: "button", "aria-pressed": hidden.includes(index) ? "false" : "true" })
											.on("click", () => Message.Toggle({ index }))
											.children(name),
									),
							),
							imports > 0 && h.p.class("meta").children("STEP checks use bounding boxes and the holes you entered."),
							missing.length > 0 && h.p.class("note-error").children("Showing boxes for unavailable STEP files. " + missing.join(", ")),
						),
				),
				h.p.class("meta").children("Reference only · One placement per part. Excluded from prints."),
			),
			h.div.children(
				h.h3("Assembly checks"),
				h.div
					.class("project-report")
					.attr("role", "status")
					.children(
						failed
							? "Assembly checks incomplete. Reload to try again."
							: !report
								? "Checking the saved mesh…"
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

const Fold = UiSchema.TaggedEnum({ Inspected: { report: wire<Report | null>() }, Toggled: {} });
const FoldEvents = UiSchema.TaggedEnum({ Toggled: {} });
const Inspect = Command.make("InspectAssembly", { args: { stl: Schema.String, parts: wire<PurchasedPart[]>() } }, ({ stl, parts }) =>
	Effect.tryPromise(async (signal) => {
		const response = await fetch(stl, { signal });
		if (!response.ok) throw new Error();
		return check(new Uint8Array(await response.arrayBuffer()), parts, signal);
	}).pipe(Effect.match({ onSuccess: (report) => Fold.Inspected({ report }), onFailure: () => Fold.Inspected({ report: null }) })),
);

/**
 * What to look at before building, one line until it is opened: whether the bought parts have room in the design, and
 * what else the page found. Opened, it shows the parts in place.
 */
export const BuildWarnings = Html.component({
	name: "BuildWarnings",
	props: Schema.Struct({
		/** The design the placed parts are checked in. Null without a design or a placed part. */
		stl: Schema.NullOr(Schema.String),
		parts: wire<PurchasedPart[]>(),
		/** The designs to check in instead, when there are several. */
		against: Schema.Array(Schema.Struct({ label: Schema.String, href: Schema.String, current: Schema.Boolean })),
		others: Schema.Array(Schema.String),
		/** The page keeps it, so that the line stays open when a part is moved and checked again. */
		open: Schema.Boolean,
	}),
	/** `report` is undefined until the check is done, and null when it couldn't be done. */
	model: Schema.Struct({ report: wire<Report | null | undefined>() }),
	message: Fold,
	events: FoldEvents,
	restore: false,
}).make({
	init: ($) => {
		const { stl, parts } = $.props;
		const next = $.set({ report: undefined });
		return stl ? next.run(Inspect.make({ stl, parts })) : next;
	},
	update: {
		Inspected: ($, { report }) => $.evolve({ report }),
		Toggled: ($) => $.emit(FoldEvents.Toggled()),
	},
	view: (h, { report }) => {
		const { stl, parts, against, others, open } = h.props;
		const count = others.length + (report === null ? 1 : (report?.filter(({ status }) => status !== "pass").length ?? 0));
		const section = h.section.class("project-fold");
		// Nothing to say, or not known yet: no line that would read "Warnings (0)".
		if (!count && (!stl || report === undefined)) return section.attr("hidden", "");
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
				stl !== null &&
				against.length > 1 &&
				h.nav
					.class("project-against")
					.attr("aria-label", "Check against")
					.children(
						against.map(({ label, href, current }) =>
							h.a
								.key(href)
								.attrs({ href, "aria-current": current ? "true" : undefined })
								.children(label),
						),
					),
			open && stl !== null && Assembly(h, { key: "scene", props: { stl, parts } }),
		);
	},
});

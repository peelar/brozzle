import { Effect, Result, Schema, Stream } from "effect";
import { Base64 } from "effect/encoding";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { SavedVersion } from "../../src/api.ts";
import type { Hole, MeshReport, RemixPreview, RemixRequest, RemixSave } from "../../src/remix-types.ts";
import { newId } from "./insecure.ts";
import { AppRoute, Message, post, StudioDef, type StudioModel, wire } from "./studio.ts";
import { crumbs, homeOf, PageHeader, wayBack } from "./trail.ts";
import { Blank, size } from "./ui.ts";

// Use the recognised outline and measured centres. The dashed circle marks the old position.
function drawing(canvas: HTMLCanvasElement, report: MeshReport, selected: number, { x, y, diameter }: Hole) {
	const ctx = canvas.getContext("2d")!;
	ctx.clearRect(0, 0, canvas.width, canvas.height);
	const p = report.plate!;
	const s = Math.min(780 / p.width, 290 / p.depth);
	const left = 460 - (p.width * s) / 2,
		bottom = 181 + (p.depth * s) / 2;
	ctx.lineWidth = 4;
	ctx.strokeStyle = "#22221f";
	ctx.fillStyle = "#ffd21f";
	ctx.fillRect(left, bottom - p.depth * s, p.width * s, p.depth * s);
	ctx.strokeRect(left, bottom - p.depth * s, p.width * s, p.depth * s);
	function circle(cx: number, cy: number, d: number, fill?: string) {
		ctx.beginPath();
		ctx.arc(left + (cx - p.x) * s, bottom - (cy - p.y) * s, (d * s) / 2, 0, Math.PI * 2);
		if (fill) {
			ctx.fillStyle = fill;
			ctx.fill();
		}
		ctx.stroke();
	}
	report.holes.forEach((hole, index) => {
		if (index !== selected) circle(hole.x, hole.y, hole.diameter, "#fffdf6");
	});
	const old = report.holes[selected]!;
	ctx.setLineDash([9, 7]);
	circle(old.x, old.y, old.diameter);
	ctx.setLineDash([]);
	if ([x, y, diameter].every(Number.isFinite) && diameter > 0) circle(x, y, diameter, "#ff70a9");
	ctx.font = "bold 30px Archivo, sans-serif";
	ctx.fillStyle = "#22221f";
	ctx.textAlign = "center";
	ctx.fillText("Top view  ·  " + size(report.size), 460, 379);
}

const Diagram = Mount.make(
	"RemixDiagram",
	{ args: { report: wire<MeshReport>(), selected: Schema.Number, dimensions: wire<Hole>() } },
	(canvas: HTMLCanvasElement, _, changes) =>
		Stream.runForEach(changes, ({ report, selected, dimensions }) => Effect.sync(() => drawing(canvas, report, selected, dimensions))).pipe(
			Effect.as(Component.noop),
		),
);

// Keep the camera when comparing a repair or hole edit. A scale change needs a new fit.
const ShowMesh = Mount.make("RemixMesh", { args: { bytes: Schema.Uint8Array, fit: Schema.Boolean } }, (canvas: HTMLCanvasElement, _, changes) =>
	Effect.gen(function* () {
		const { createViewer } = yield* Effect.tryPromise(() => import("./viewer.ts"));
		const viewer = yield* Effect.acquireRelease(
			Effect.try(() => createViewer(canvas)),
			(viewer) => Effect.sync(() => viewer.close()),
		);
		yield* Stream.runForEach(changes, ({ bytes, fit }) => Effect.try(() => viewer.show(bytes, fit)));
	}).pipe(
		Effect.scoped,
		Effect.catch(() => Effect.sync(() => void (canvas.dataset.failed = ""))),
		Effect.as(Component.noop),
	),
);

const Version = Schema.Struct({ design: Schema.String, version: Schema.Number });
const Mesh = Schema.Struct({ target: Version, title: Schema.String, report: wire<MeshReport>(), bytes: Schema.Uint8Array });
const Preview = Schema.Struct({ body: wire<RemixRequest>(), hash: Schema.String, note: Schema.String, report: wire<MeshReport>(), bytes: Schema.Uint8Array });
const Operation = Schema.Literals(["repair", "scale", "hole"]);
const Field = Schema.Literals(["percent", "x", "y", "diameter"]);
const Action = UiSchema.TaggedEnum({
	Inspected: { mesh: Mesh },
	Select: { operation: Operation, hole: Schema.Number },
	Edit: { field: Field, value: Schema.String },
	Build: {},
	Built: { preview: Preview, request: Schema.String },
	Compare: {},
	Rename: { name: Schema.String, request: Schema.String },
	Save: {},
	Saved: Version.fields,
	Failed: { reason: Schema.String },
});
const Events = UiSchema.TaggedEnum({ Saved: Version.fields });
const failed = (e: unknown) => Action.Failed({ reason: (e as Error).message });
const Inspect = Command.make("InspectMesh", { args: { target: Version } }, ({ target }) =>
	Effect.gen(function* () {
		const title = `${target.design.replaceAll("-", " ")} v${target.version}`;
		const report = yield* Effect.tryPromise({ try: (signal) => post<MeshReport>("remix/inspect", target, signal), catch: failed });
		const bytes = yield* Effect.tryPromise({
			try: async (signal) => {
				const response = await fetch(`/api/designs/${target.design}/v${target.version}/model.stl`, { signal });
				if (!response.ok) throw new Error("Couldn’t open this version.");
				return new Uint8Array(await response.arrayBuffer());
			},
			catch: failed,
		});
		return Action.Inspected({ mesh: { target, title, report, bytes } });
	}).pipe(Effect.catch(Effect.succeed)),
);
const Build = Command.make("PreviewRemix", { args: { body: wire<RemixRequest>() } }, ({ body }) =>
	Effect.tryPromise({
		try: async (signal) => {
			const { stl, hash, note, report } = await post<RemixPreview>("remix/preview", body, signal);
			return Action.Built({ preview: { body, hash, note, report, bytes: Result.getOrThrow(Base64.decode(stl)) }, request: newId() });
		},
		catch: failed,
	}).pipe(Effect.catch(Effect.succeed)),
);
const Save = Command.make("SaveRemix", { args: { body: wire<RemixSave>() } }, ({ body }) =>
	Effect.tryPromise({ try: (signal) => post<SavedVersion>("remix/save", body, signal), catch: failed }).pipe(
		Effect.match({ onSuccess: ({ design, version }) => Action.Saved({ design, version }), onFailure: (error) => error }),
	),
);

const coordinates = (hole?: Hole) => ({ x: String(hole?.x ?? 0), y: String(hole?.y ?? 0), diameter: String(hole?.diameter ?? 0) });
const dimensions = ({ x, y, diameter }: ReturnType<typeof coordinates>) => ({ x: parseFloat(x), y: parseFloat(y), diameter: parseFloat(diameter) });
const reset = { preview: null, error: "", before: false };
const empty = { ...reset, mesh: null, operation: "scale" as const, hole: 0, ...coordinates(), percent: "100", name: "", request: "", pending: null };
const Editor = Html.component({
	name: "Remix",
	props: Version,
	model: Schema.Struct({
		mesh: Schema.NullOr(Mesh),
		operation: Operation,
		hole: Schema.Number,
		x: Schema.String,
		y: Schema.String,
		diameter: Schema.String,
		percent: Schema.String,
		preview: Schema.NullOr(Preview),
		before: Schema.Boolean,
		name: Schema.String,
		request: Schema.String,
		pending: Schema.NullOr(Schema.Literals(["inspect", "build", "save"])),
		error: Schema.String,
	}),
	message: Action,
	events: Events,
	restore: false,
}).make({
	init: ($) => $.set({ ...empty, pending: "inspect" }).run(Inspect.make({ target: $.props })),
	update: {
		Inspected: ($, { mesh }) => {
			const { canRepair, holes } = mesh.report;
			return $.evolve({ mesh, pending: null, operation: canRepair ? "repair" : holes.length ? "hole" : "scale", ...coordinates(holes[0]) });
		},
		Select: ($, { operation, hole }) => $.evolve({ ...reset, operation, hole, ...coordinates($.model.mesh?.report.holes[hole]) }),
		Edit: ($, { field, value }) => $.evolve({ ...reset, [field]: value }),
		Build: ($) => {
			const { mesh, operation, hole, percent, pending } = $.model;
			if (!mesh || pending) return $.model;
			const body = {
				...mesh.target,
				operation,
				...(operation === "hole" ? { hole, ...dimensions($.model) } : operation === "scale" ? { percent: Number(percent) } : {}),
			};
			return $.evolve({ ...reset, pending: "build" }).run(Build.make({ body }));
		},
		Built: ($, { preview, request }) =>
			$.evolve({
				pending: null,
				preview,
				request,
				name: $.model.mesh!.title.slice(0, 68) + { repair: " repaired", scale: " scaled", hole: " new hole" }[preview.body.operation],
			}),
		Compare: ($) => $.evolve({ before: !$.model.before }),
		Rename: ($, { name, request }) => $.evolve({ name, request }),
		Save: ($) => {
			const { preview, name, request, pending } = $.model;
			if (!preview || pending) return $.model;
			return $.evolve({ pending: "save", error: "" }).run(Save.make({ body: { ...preview.body, hash: preview.hash, name: name.trim(), request } }));
		},
		Saved: ($, saved) => $.emit(Events.Saved(saved)),
		Failed: ($, { reason }) => $.evolve({ pending: null, error: reason }),
	},
	view: (h, model) => {
		const { pending, error, mesh, operation, hole, preview, before, name } = model;
		const disabled = pending ? "" : undefined;
		const numeric = (label: string, field: typeof Field.Type, min?: string, max?: string) =>
			h.label
				.key(field)
				.class("field")
				.children(
					label,
					h.input
						.attrs({ type: "number", step: "any", required: "", min, max, disabled })
						.value(model[field])
						.on("input", ({ value }) => Action.Edit({ field, value })),
				);
		const report = mesh?.report;
		const shown = before ? null : preview;
		const { x, y, diameter } = dimensions(model);
		return h.div.class("remix-root").children(
			pending === "inspect" && h.p.class("meta").attr("role", "status").children("Inspecting mesh…"),
			mesh &&
				report &&
				h.div
					.key("work")
					.class("remix-work")
					.children(
						h.div.class("remix-visual").children(
							h.div
								.class("model-view")
								.children(
									h.canvas
										.attrs({ role: "img", "aria-label": "Mesh preview" })
										.onMount(ShowMesh({ bytes: shown?.bytes ?? mesh.bytes, fit: !preview || operation === "scale" })),
									h.p.class("model-view-failed").children("3D preview unavailable in this browser."),
								),
							h.p.class("meta").children((shown ? "Preview · " : "Original · ") + size(shown?.report.size ?? report.size)),
							report.closed &&
								operation === "hole" &&
								h.div.class("remix-diagram").children(
									h.canvas
										.attrs({
											width: "920",
											height: "400",
											role: "img",
											"aria-label": `Top view of the plate. Selected hole at X ${x}, Y ${y}, diameter ${diameter} mm.`,
										})
										.onMount(Diagram({ report, selected: hole, dimensions: { x, y, diameter } })),
								),
						),
						h.div.class("remix-controls").children(
							h.h2(mesh.title),
							h.p
								.class("meta")
								.children(
									report.triangles.toLocaleString() +
										" triangles · " +
										(report.closed ? "One closed shell" : `${report.openEdges} open edges · ${report.nonManifold} non-manifold edges`),
								),
							!report.closed
								? h.p("This mesh needs manual repair. Choose one closed shell to avoid losing surfaces or filling cavities.")
								: [
										report.canRepair
											? h.p(
													"Faces to correct · " +
														[
															report.duplicates && report.duplicates + " duplicate",
															report.degenerate && report.degenerate + " degenerate",
															report.flipped && report.flipped + " reversed",
														]
															.filter(Boolean)
															.join(", "),
												)
											: !report.holes.length && h.p.class("meta").children("Hole editing is available on rectangular plates with round through-holes."),
										h.form
											.class("fields")
											.on("submit", () => Action.Build())
											.children(
												h.label.class("field").children(
													"Operation",
													h.select
														.attr("disabled", disabled)
														.value(operation)
														.on("change", ({ value }) => Action.Select({ operation: value as typeof Operation.Type, hole }))
														.children(
															report.canRepair
																? h.option.attr("value", "repair").children("Repair faces")
																: [
																		!!report.holes.length && h.option.attr("value", "hole").children("Move or resize a hole"),
																		h.option.attr("value", "scale").children("Scale uniformly"),
																	],
														),
												),
												h.div.class("fields").children(
													operation === "scale" && numeric("Scale (%)", "percent", "1", "1000"),
													operation === "hole" && [
														h.label.class("field").children(
															"Through-hole",
															h.select
																.attr("disabled", disabled)
																.value(String(hole))
																.on("change", ({ value }) => Action.Select({ operation, hole: Number(value) }))
																.children(
																	report.holes.map((p, i) =>
																		h.option
																			.key(String(i))
																			.attr("value", String(i))
																			.children(`Hole ${i + 1} · X ${p.x} · Y ${p.y}`),
																	),
																),
														),
														h.p.class("meta").children("Centre in model coordinates · mm"),
														h.div.class("remix-row").children(numeric("X", "x"), numeric("Y", "y"), numeric("Diameter", "diameter", "0.2")),
													],
												),
												h.button
													.class("button primary")
													.attrs({ type: "submit", disabled })
													.children(pending === "build" ? "Building…" : "Preview changes"),
											),
										preview &&
											h.form
												.class("fields")
												.on("submit", () => Action.Save())
												.children(
													h.strong(preview.note),
													h.button
														.class("text-button")
														.attr("type", "button")
														.on("click", Action.Compare())
														.children(before ? "Show preview" : "Show original"),
													h.label.class("field").children(
														"New design name",
														h.input
															.attrs({ maxlength: "80", required: "", disabled })
															.value(name)
															.on("input", ({ value }) => Action.Rename({ name: value, request: newId() })),
													),
													h.button.class("button primary").attrs({ type: "submit", disabled }).children("Save a copy"),
												),
									],
						),
					),
			error && h.p.class("note-error").attr("role", "alert").children(error),
		);
	},
});

export const remixPage = StudioDef.fragment((h, model: StudioModel, connected: boolean | undefined, design?: string, version?: number) => {
	const designs = AsyncResult.getOrElse(h.queries.designs, () => []);
	const parent = design && version ? AppRoute.Design({ params: { id: design }, search: { v: version } }) : homeOf([]);
	return h.main.class("page remix").children(
		PageHeader(h, {
			back: wayBack(model, designs, parent),
			of: crumbs.design(
				AsyncResult.getOrElse(h.queries.projects, () => []),
				designs.find(({ id }) => id === design),
				version,
			),
			title: "Scale or move a hole",
		}),
		connected === undefined
			? false
			: !connected
				? Blank(h, "server", "Studio required", "Connect to a studio to change a mesh.")
				: !design || !version
					? Blank(h, "adjust", "No design chosen", "Open a design, then choose Adjust.")
					: Editor(h, { key: design + "/" + version, props: { design, version }, onEmit: { Saved: (saved) => Message.SavedDesign(saved) } }),
	);
});

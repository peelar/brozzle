import { Effect, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { DesignVersion, FitChoice, FitRequest, FitTest } from "../../src/api.ts";
import { stripGeometry } from "../../src/fit-geometry.ts";
import { AppRoute, post, wire } from "./studio.ts";
import { ModelView } from "./model-view.ts";
import { Icon } from "./ui.ts";

const letters = ["A", "B", "C"] as const;
const misses = { narrow: "All too narrow", wide: "All too wide", short: "Too short", other: "Other problem" };
const suggestion = { narrow: "Try larger widths.", wide: "Try smaller widths.", short: "Measure the height again.", other: "Describe the problem in chat." };
const designLink = (id: string, version: number) => AppRoute.Design.href({ params: { id }, search: { v: version } });
export const stripUrl = (id: string) => `/api/fits/${id}.stl`;

// Orthographic front with a receding top edge. The CAD builder supplies all dimensions.
const Diagram = Mount.make("FitDiagram", { args: { test: wire<FitTest>(), selected: Schema.Number } }, (canvas: HTMLCanvasElement, { test, selected }) =>
	Effect.sync(() => {
		const ctx = canvas.getContext("2d")!;
		const { pitch, length, top, foot } = stripGeometry(test);
		const { wall, height, widths } = test;
		const scale = Math.min(503 / (length + wall + foot), 144 / (top + wall * 0.6));
		const start = (560 - (length + wall + foot) * scale) / 2;
		const base = 93 + ((top + wall * 0.6) * scale) / 2;
		ctx.setTransform(2, 0, 0, 2, 0, 0);
		ctx.lineWidth = 2;
		ctx.lineJoin = "round";
		ctx.strokeStyle = "#22221f";
		ctx.textAlign = "center";
		const face = (color: string, ...points: [number, number, number][]) => {
			ctx.beginPath();
			for (const [x, y, z] of points) ctx.lineTo(start + (x + y) * scale, base - (z + y * 0.6) * scale);
			ctx.closePath();
			ctx.fillStyle = color;
			ctx.fill();
			ctx.stroke();
		};
		const depth = foot + wall;
		face("#ffe79b", [0, 0, top], [0, wall, top], [length, wall, top], [length, 0, top]);
		face("#ffe79b", [length - foot, wall, 1.6], [length, wall, 1.6], [length, depth, 1.6], [length - foot, depth, 1.6]);
		face("#ce941c", [length, 0, 0], [length, 0, top], [length, wall, top], [length, wall, 1.6], [length, depth, 1.6], [length, depth, 0]);
		face("#ffd044", [0, 0, 0], [length, 0, 0], [length, 0, top], [0, 0, top]);
		widths.forEach((width, i) => {
			const x = (i + 0.5) * pitch;
			const a = x - width / 2,
				b = x + width / 2,
				z = 5 + height;
			const inset = Math.min(wall, width * 0.45, height * 0.75);
			face("#fffdf6", [a, 0, 5], [a, 0, z], [b, 0, z], [b, 0, 5]);
			face("#bc8214", [a, 0, 5], [a, 0, z], [a, inset, z - inset * 0.6], [a, inset, 5]);
			face("#ffe79b", [a, 0, 5], [a, inset, 5], [b - inset, inset, 5], [b, 0, 5]);
			ctx.fillStyle = "#22221f";
			ctx.font = `${Math.min(25, scale * 5)}px Bungee, sans-serif`;
			ctx.fillText(letters[i]!, start + x * scale, base - (z + 2.4) * scale);
			ctx.font = "bold 21px Archivo, sans-serif";
			ctx.fillText(width + " mm", 94 + i * 186, 212);
			ctx.beginPath();
			ctx.moveTo(start + x * scale, base + 3);
			ctx.lineTo(94 + i * 186, 189);
			ctx.stroke();
			if (selected === i) {
				ctx.save();
				ctx.strokeStyle = "#21704c";
				ctx.lineWidth = 5;
				ctx.strokeRect(start + a * scale - 5, base - z * scale - 5, width * scale + 10, height * scale + 10);
				ctx.restore();
			}
		});
	}).pipe(Effect.as(Component.noop)),
);

const Step = Schema.Literals(["strip", "choose", "miss", ...letters]);
const Action = UiSchema.TaggedEnum({
	Toggle: {},
	Pick: { step: Step },
	Edit: { field: Schema.String, value: Schema.String },
	Send: { choice: wire<FitChoice>() },
	Saved: { test: wire<FitTest>() },
	Failed: { reason: Schema.String },
});

const RecordFit = Command.make(
	"RecordFit",
	{ args: { id: Schema.String, choice: wire<FitChoice>(), material: Schema.String, printer: Schema.String } },
	(body) =>
		Effect.tryPromise({ try: (signal) => post<FitTest>("fits/result", body, signal), catch: (e) => (e as Error).message }).pipe(
			Effect.match({ onSuccess: (test) => Action.Saved({ test }), onFailure: (reason) => Action.Failed({ reason }) }),
		),
);

export const Fit = Html.component({
	name: "Fit",
	props: Schema.Struct({ test: wire<FitTest>(), latest: Schema.Number }),
	message: Action,
	model: Schema.Struct({
		before: Schema.Boolean,
		step: Step,
		pending: Schema.Boolean,
		error: Schema.String,
		material: Schema.String,
		printer: Schema.String,
		saved: Schema.NullOr(wire<FitTest>()),
	}),
	restore: false,
}).make({
	init: () => ({ before: false, step: "strip" as const, pending: false, error: "", material: "", printer: "", saved: null }),
	update: {
		Toggle: ($) => $.evolve({ before: !$.model.before }),
		Pick: ($, { step }) => $.evolve({ before: false, step, error: "" }),
		Edit: ($, { field, value }) => $.evolve(field === "printer" ? { printer: value } : { material: value }),
		Send: ($, { choice }) =>
			$.model.pending
				? $.model
				: $.evolve({ pending: true, error: "" }).run(RecordFit.make({ id: $.props.test.id, choice, printer: $.model.printer, material: $.model.material })),
		Saved: ($, { test }) => $.evolve({ saved: test, pending: false }),
		Failed: ($, { reason }) => $.evolve({ pending: false, error: reason }),
	},
	view: (h, model) => {
		const test = model.saved ?? h.props.test;
		const { id, design, version, widths, height, wall, result, parameter, original } = test;
		const stale = !result && h.props.latest > version;
		const selected = letters.findIndex((c) => c === (result?.choice ?? model.step));
		const picked = letters[selected];
		const pick = (step: typeof Step.Type) => Action.Pick({ step });
		const failed = result && !picked ? (result.choice as keyof typeof misses) : null;
		return h.section
			.class("fit-test")
			.attr("aria-label", "Opening fit test")
			.children(
				h.h3.children(h.span.class("tag").children("Fit test"), " · ", parameter),
				h.p.class("meta").children(h.a.attr("href", designLink(design, version)).children("v" + version), ` · Upright · ${height} mm high · ${wall} mm wall`),
				h.canvas
					.key(String(selected))
					.attrs({ width: "1120", height: "448", role: "img", "aria-label": widths.map((w, i) => letters[i] + " " + w + " mm").join(", ") })
					.onMount(Diagram({ test, selected })),
				result
					? h.div
							.class("fit-history")
							.children(
								h.strong(failed ? misses[failed] : `${picked} fit · ${widths[selected]} mm`),
								h.p(failed ? suggestion[failed] : "Only the sample opening was tested."),
								h.p.class("meta").children([result.printer, result.material].filter(Boolean).join(" · ")),
								!!result.version && h.a.attr("href", designLink(design, result.version)).children("View v" + result.version),
							)
					: stale
						? h.p("A newer version exists. Check its dimensions before testing again.")
						: model.pending
							? h.p.attr("role", "status").children("Saving result…")
							: model.step === "strip"
								? [
										h.div.class("actions").children(
											h.a
												.class("button primary")
												.attr("href", AppRoute.Slicing.href({ search: { design, v: version, fit: id } }))
												.children(Icon(h, "slicing"), "Prepare strip"),
											h.a
												.class("button")
												.attrs({ href: stripUrl(id), download: `fit-${parameter}.stl` })
												.children(Icon(h, "download"), "STL"),
										),
										h.button.class("text-button").on("click", pick("choose")).children("I have the strip"),
									]
								: h.div.class("fit-response").children(
										model.step === "choose"
											? [
													h.p("Which is the smallest opening that fits comfortably?"),
													h.div
														.class("fit-choices")
														.children(letters.map((letter) => h.button.key(letter).class("button").on("click", pick(letter)).children(letter))),
													h.button.class("text-button").on("click", pick("miss")).children("None worked"),
												]
											: model.step === "miss"
												? [
														h.p("Record what went wrong. The design stays unchanged."),
														h.div.class("fit-misses").children(
															Object.entries(misses).map(([choice, label]) =>
																h.button
																	.key(choice)
																	.class("button")
																	.on("click", Action.Send({ choice: choice as FitChoice }))
																	.children(label),
															),
														),
													]
												: picked && [
														h.strong(`${picked} fit · ${original} → ${widths[selected]} mm`),
														ModelView(
															h,
															{
																stl: model.before ? `/api/designs/${design}/v${version}/model.stl` : `/api/fits/${id}/${picked}.stl`,
																label: model.before ? "Original part" : "Proposed part",
																view: id,
															},
															[],
														),
														h.button
															.class("text-button")
															.on("click", Action.Toggle())
															.children(model.before ? "Show proposed width" : "Show original width"),
														h.p(`Change ${parameter} in a new version. Anything linked to it will update too.`),
														h.button
															.class("button primary")
															.on("click", Action.Send({ choice: picked }))
															.children(`Save v${version + 1}`),
													],
										h.details.class("fit-settings").children(
											h.summary("Printer and material (optional)"),
											(["printer", "material"] as const).map((field) =>
												h.label
													.key(field)
													.class("field")
													.children(
														field === "printer" ? "Printer" : "Material",
														h.input
															.attrs({ maxlength: "80" })
															.value(model[field])
															.on("input", ({ value }) => Action.Edit({ field, value })),
													),
											),
										),
										h.button
											.class("text-button")
											.on("click", pick(model.step === "choose" ? "strip" : "choose"))
											.children("Back"),
									),
				model.error && h.p.class("note-error").attr("role", "alert").children(model.error),
			);
	},
});

type Lengths = NonNullable<DesignVersion["parameters"]>;
const Create = UiSchema.TaggedEnum({
	Open: {},
	Close: {},
	Loaded: { lengths: wire<Lengths>() },
	Choose: { name: Schema.String },
	Change: { index: Schema.Number, value: Schema.String },
	Submit: {},
	Built: { test: wire<FitTest>() },
	Failed: { reason: Schema.String },
});
const CreateEvents = UiSchema.TaggedEnum({ Made: { test: wire<FitTest>() }, Closed: {} });
/** The agent's paused call `task` in `chat`, which the strip answers. */
const Asked = Schema.Struct({ chat: Schema.String, task: Schema.String });

const LoadLengths = Command.make("LoadLengths", { args: { design: Schema.String, version: Schema.Number } }, (body) =>
	Effect.tryPromise({ try: (signal) => post<Lengths>("fits/parameters", body, signal), catch: (e) => (e as Error).message }).pipe(
		Effect.match({ onSuccess: (lengths) => Create.Loaded({ lengths }), onFailure: (reason) => Create.Failed({ reason }) }),
	),
);
const Build = Command.make("BuildStrip", { args: { input: wire<FitRequest>(), asked: Schema.optional(Asked) } }, ({ input, asked }) =>
	Effect.tryPromise({
		try: (signal) => post<FitTest>(asked ? "fits/asked" : "fits", { ...input, ...asked }, signal),
		catch: (e) => (e as Error).message,
	}).pipe(Effect.match({ onSuccess: (test) => Create.Built({ test }), onFailure: (reason) => Create.Failed({ reason }) })),
);
/** Closing what the agent asked for answers it. */
const Decline = Command.make("DeclineFit", { args: { asked: Asked } }, ({ asked }) =>
	Effect.tryPromise({ try: (signal) => post("fits/asked", { ...asked, skip: true }, signal), catch: (e) => (e as Error).message }).pipe(
		Effect.match({ onSuccess: () => Component.noop, onFailure: (reason) => Create.Failed({ reason }) }),
	),
);
const defaults = (value: number, last?: FitTest) => {
	const next = last?.result?.choice === "narrow" ? last.widths[2]! + 0.4 : last?.result?.choice === "wide" ? last.widths[0]! - 1.2 : value + 0.2;
	const start = Math.max(2, Math.min(59.2, next));
	return [start, start + 0.4, start + 0.8].map((w) => String(Number(w.toFixed(2))));
};

/** `opened` shows the form without its button, in the chat. `asked` is the agent's call it answers. */
export const NewFitProps = Schema.Struct({
	design: Schema.String,
	version: wire<DesignVersion>(),
	tests: wire<FitTest[]>(),
	opened: Schema.optional(Schema.Boolean),
	asked: Schema.optional(Asked),
});
const lengthsOf = (version: DesignVersion) => version.parameters?.filter((p) => p.value >= 2 && p.value <= 60) ?? null;
export const NewFit = Html.component({
	name: "NewFit",
	props: NewFitProps,
	message: Create,
	events: CreateEvents,
	model: Schema.Struct({
		open: Schema.Boolean,
		pending: Schema.Boolean,
		error: Schema.String,
		lengths: Schema.NullOr(wire<Lengths>()),
		name: Schema.String,
		values: Schema.Array(Schema.String),
	}),
	restore: false,
}).make({
	init: ({ props }) => ({
		open: props.opened === true,
		pending: false,
		error: "",
		lengths: props.opened ? lengthsOf(props.version) : null,
		name: "",
		values: ["", "", "", "", ""],
	}),
	update: {
		Open: ($) => {
			const { design, version } = $.props;
			const next = $.evolve({
				open: true,
				pending: !version.parameters,
				lengths: lengthsOf(version),
				error: "",
			});
			return version.parameters ? next : next.run(LoadLengths.make({ design, version: version.number }));
		},
		Close: ($) => {
			const { opened, asked } = $.props;
			if (asked) return $.model.pending ? $.model : $.evolve({ pending: true }).run(Decline.make({ asked }));
			if (opened) return $.emit(CreateEvents.Closed());
			return $.evolve({ open: false, pending: false, error: "", name: "", values: ["", "", "", "", ""] });
		},
		Built: ($, { test }) =>
			$.props.opened
				? $.evolve({ pending: false }).emit(CreateEvents.Made({ test }))
				: $.evolve({ open: false, pending: false, error: "", name: "", values: ["", "", "", "", ""] }),
		Loaded: ($, { lengths }) => $.evolve({ lengths, pending: false }),
		Choose: ($, { name }) => {
			const p = $.model.lengths?.find((row) => row.name === name);
			const last = $.props.tests.find((f) => f.version === $.props.version.number && f.parameter === name && f.result);
			const other = last ? [last.result?.choice === "short" ? "" : String(last.height), String(last.wall)] : ["", ""];
			return $.evolve({ name, values: [...(p ? defaults(p.value, last) : ["", "", ""]), ...other], error: "" });
		},
		Change: ($, { index, value }) => $.evolve({ values: $.model.values.with(index, value), error: "" }),
		Submit: ($) => {
			if ($.model.pending || !$.model.name) return $.model;
			const { values, name } = $.model;
			return $.evolve({ pending: true }).run(
				Build.make({
					...($.props.asked && { asked: $.props.asked }),
					input: {
						design: $.props.design,
						version: $.props.version.number,
						parameter: name,
						widths: values.slice(0, 3).map(Number),
						height: Number(values[3]),
						wall: Number(values[4]),
					},
				}),
			);
		},
		Failed: ($, { reason }) => $.evolve({ pending: false, error: reason }),
	},
	view: (h, { open, pending, lengths, name, values, error }) => {
		const input = (label: string, index: number) =>
			h.label.key(label).children(
				label,
				h.input
					.attrs({ type: "number", min: index === 4 ? "1.2" : "2", max: index === 4 ? "10" : "60", step: "0.01", required: "", inputmode: "decimal" })
					.value(values[index]!)
					.on("input", ({ value }) => Create.Change({ index, value })),
			);
		return h.div.class("fit-section").children(
			!open
				? h.button.class("button").on("click", Create.Open()).children(Icon(h, "plus"), "Test an opening")
				: h.form
						.class("fit-form")
						.on("submit", () => Create.Submit())
						.children(
							h.h3.class("tag").children("Test an opening"),
							lengths?.length === 0 && h.p("This needs a named width between 2 and 60 mm. Ask the designer to add one."),
							!!lengths?.length && [
								h.p("Choose the width of a rectangular opening in an upright wall. All sizes in mm."),
								h.label.class("field").children(
									"Opening width",
									h.select
										.attrs({ required: "" })
										.value(name)
										.on("change", ({ value }) => Create.Choose({ name: value }))
										.children(
											h.option.attr("value", "").children("Choose a parameter"),
											lengths.map((p) =>
												h.option
													.key(p.name)
													.attr("value", p.name)
													.children(p.name + " · " + p.value + " mm"),
											),
										),
								),
								name &&
									h.div
										.class("fit-fields")
										.children(
											h.div.class("sizes").children(letters.map(input)),
											h.div.class("sizes pair").children(input("Opening height", 3), input("Wall thickness", 4)),
										),
							],
							error && h.p.class("note-error").attr("role", "alert").children(error),
							pending
								? h.p.attr("role", "status").children(name ? "Building strip…" : "Reading dimensions…")
								: h.div.class("actions").children(
										name && h.button.class("button primary").attr("type", "submit").children("Make strip"),
										h.button
											.class("button")
											.attr("type", "button")
											.on("click", Create.Close())
											.children(h.props.asked ? "Skip" : "Cancel"),
									),
						),
		);
	},
});

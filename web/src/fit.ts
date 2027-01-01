import { Effect, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { FitChoice, FitTest } from "../../src/api.ts";
import { cadWords } from "../../src/design-name.ts";
import { stripGeometry } from "../../src/fit-geometry.ts";
import { AppRoute, post, wire } from "./studio.ts";
import { FitConditions } from "./fit-conditions.ts";
import { ModelView } from "./model-view.ts";
import { Actions, Icon, IconLink } from "./ui.ts";

const letters = ["A", "B", "C"] as const;
const misses = { narrow: "All too narrow", wide: "All too wide", short: "Too short", other: "Other problem" };
const sampleMisses = { narrow: "All too tight", wide: "All too loose", other: "Other problem" };
const suggestion = {
	narrow: "Ask in the chat for a strip with wider openings.",
	wide: "Ask in the chat for a strip with narrower openings.",
	short: "Ask in the chat for a strip with higher openings.",
	other: "Describe the problem in the chat.",
};
const designLink = (id: string, version: number) => AppRoute.Design.href({ params: { id }, search: { v: version } });
/** What the opening is for, in the person's words. Tests from before they had a label show the dimension's name. */
export const fitName = ({ label, parameter }: FitTest) => label ?? cadWords(parameter);
export const stripUrl = (id: string) => `/api/fits/${id}.stl`;

// Orthographic front with a receding top edge. The CAD builder supplies all dimensions.
const Diagram = Mount.make("FitDiagram", { args: { test: wire<FitTest>(), selected: Schema.Number } }, (canvas: HTMLCanvasElement, { test, selected }) =>
	Effect.sync(() => {
		if (test.sample) return;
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
	SelectJob: { job: Schema.String },
	Pick: { step: Step },
	Edit: { field: Schema.String, value: Schema.String },
	Send: { choice: wire<FitChoice>() },
	Saved: { test: wire<FitTest>() },
	Failed: { reason: Schema.String },
});

const RecordFit = Command.make(
	"RecordFit",
	{ args: { id: Schema.String, choice: wire<FitChoice>(), material: Schema.String, printer: Schema.String, job: Schema.String } },
	(body) =>
		Effect.tryPromise({ try: (signal) => post<FitTest>("fits/result", body, signal), catch: (e) => (e as Error).message }).pipe(
			Effect.match({ onSuccess: (test) => Action.Saved({ test }), onFailure: (reason) => Action.Failed({ reason }) }),
		),
);

export const Fit = Html.component({
	name: "Fit",
	props: Schema.Struct({ test: wire<FitTest>(), current: Schema.Number }),
	message: Action,
	model: Schema.Struct({
		before: Schema.Boolean,
		step: Step,
		pending: Schema.Boolean,
		error: Schema.String,
		material: Schema.String,
		printer: Schema.String,
		saved: Schema.NullOr(wire<FitTest>()),
		job: Schema.String,
	}),
	restore: false,
}).make({
	init: () => ({ before: false, step: "strip" as const, pending: false, error: "", material: "", printer: "", saved: null, job: "" }),
	update: {
		SelectJob: ($, { job }) => $.evolve({ job }),
		Toggle: ($) => $.evolve({ before: !$.model.before }),
		Pick: ($, { step }) => $.evolve({ before: false, step, error: "" }),
		Edit: ($, { field, value }) => $.evolve(field === "printer" ? { printer: value } : { material: value }),
		Send: ($, { choice }) =>
			$.model.pending
				? $.model
				: $.evolve({ pending: true, error: "" }).run(
						RecordFit.make({ id: $.props.test.id, choice, printer: $.model.printer, material: $.model.material, job: $.model.job }),
					),
		Saved: ($, { test }) => $.evolve({ saved: test, pending: false }),
		Failed: ($, { reason }) => $.evolve({ pending: false, error: reason }),
	},
	view: (h, model) => {
		const test = model.saved ?? h.props.test;
		const { id, design, version, widths, result, original } = test;
		const name = fitName(test);
		const dimension = cadWords(test.parameter);
		const choices = test.sample ? sampleMisses : misses;
		const stale = !result && h.props.current !== version;
		const selected = letters.findIndex((c) => c === (result?.choice ?? model.step));
		const picked = letters[selected];
		const pick = (step: typeof Step.Type) => Action.Pick({ step });
		const failed = result && !picked ? (result.choice as keyof typeof misses) : null;
		return h.section
			.class("fit-test")
			.attr("aria-label", test.sample ? "Fit samples" : "Opening fit test")
			.children(
				h.div
					.class("card-head")
					.children(
						h.h2.children(h.span.class("tag").children("Fit test"), " · ", name),
						!result &&
							!stale &&
							model.step === "strip" &&
							IconLink(h, { icon: "download", label: "Download STL", href: stripUrl(id) }).attr("download", "fit-test.stl"),
					),
				!result &&
					model.step === "strip" &&
					!stale &&
					h.p(
						test.sample
							? "Three sections cut from your design. Keep them in order when you take them off the bed."
							: "A small strip with three openings. Print it and try the real thing in each, before you print the whole part.",
					),
				test.sample
					? (!picked || result) &&
							h.div
								.class("fit-response")
								.children(
									ModelView(h, { stl: stripUrl(id), label: "Three fit samples with labels", view: "samples-" + id, isInline: true }, []),
									h.p.class("meta").children(dimension, " · ", widths.map((w, i) => letters[i] + " " + w + " mm").join(" · ")),
								)
					: h.canvas
							.key(String(selected))
							.attrs({ width: "1120", height: "448", role: "img", "aria-label": widths.map((w, i) => letters[i] + " " + w + " mm").join(", ") })
							.onMount(Diagram({ test, selected })),
				result
					? h.div
							.class("fit-history")
							.children(
								h.strong(failed ? (test.sample && failed !== "short" ? sampleMisses[failed] : misses[failed]) : `${picked} fits · ${widths[selected]} mm`),
								h.p(
									failed
										? test.sample
											? "Tell the chat what went wrong to try another set."
											: suggestion[failed]
										: test.sample
											? "Only this section was tested."
											: "Only the sample opening was tested.",
								),
								h.p
									.class("meta")
									.children(
										[result.printer, result.material, result.evidence && result.evidence.nozzle + " mm nozzle", result.evidence?.layer]
											.filter(Boolean)
											.join(" · "),
									),
								!!result.version && h.a.attr("href", designLink(design, result.version)).children("View v" + result.version),
							)
					: stale
						? h.p(`The main version is v${h.props.current} now. Check its dimensions before testing again.`)
						: model.pending
							? h.p.attr("role", "status").children("Saving result…")
							: model.step === "strip"
								? Actions(
										h,
										h.a
											.class("button primary")
											.attr("href", AppRoute.Slicing.href({ search: { design, v: version, fit: id } }))
											.children(Icon(h, "slicing"), test.sample ? "Slice samples" : "Slice test strip"),
										h.button.class("text-button").on("click", pick("choose")).children("I’ve printed it"),
									)
								: h.div.class("fit-response").children(
										model.step === "choose"
											? [
													h.p(test.sample ? "Which sample fit best?" : "Which is the smallest opening it goes into easily?"),
													h.div
														.class("fit-choices")
														.children(letters.map((letter) => h.button.key(letter).class("button").on("click", pick(letter)).children(letter))),
													h.button.class("text-button").on("click", pick("miss")).children("None worked"),
												]
											: model.step === "miss"
												? [
														h.p("Record what went wrong. The design stays unchanged."),
														h.div.class("fit-misses").children(
															Object.entries(choices).map(([choice, label]) =>
																h.button
																	.key(choice)
																	.class("button")
																	.on("click", Action.Send({ choice: choice as FitChoice }))
																	.children(label),
															),
														),
													]
												: picked && [
														h.strong(`${picked} fits · ${original} → ${widths[selected]} mm`),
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
															.children(
																test.sample
																	? model.before
																		? "Show proposed part"
																		: "Show original part"
																	: model.before
																		? "Show proposed width"
																		: "Show original width",
															),
														h.p(
															test.sample
																? `Set ${dimension} to ${widths[selected]} mm in a new version. Sizes that follow from it change too.`
																: `Save a new version with a ${widths[selected]} mm opening. Sizes that follow from it change too.`,
														),
														h.button
															.class("button primary")
															.on("click", Action.Send({ choice: picked }))
															.children(`Save v${version + 1}`),
													],
										FitConditions(h, { test, selected: model.job }, { Selected: ({ job }) => Action.SelectJob({ job }) }),
										!model.job &&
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

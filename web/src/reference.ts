import { Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import type { Place, Reference } from "../../src/api.ts";
import { placesOf } from "../../src/assembly.ts";
import { ImportStep, type Imported } from "./reference-import.ts";
import { wire } from "./studio.ts";

if (typeof document !== "undefined") void import("./reference.css");

const faces = [
	["", "None"],
	["front", "Front (−Y)"],
	["back", "Back (+Y)"],
	["left", "Left (−X)"],
	["right", "Right (+X)"],
	["top", "Top (+Z)"],
	["bottom", "Bottom (−Z)"],
] as const;

const NOWHERE: Reference = { x: 0, y: 0, z: 0, width: 0, depth: 0, height: 0, holes: [] };
const SIDES = [
	["top", "Its top"],
	["bottom", "Its underside"],
	["front", "Its front"],
	["back", "Its back"],
	["left", "Its left side"],
	["right", "Its right side"],
] as const;

/** The surrounding part form submits only enabled reference fields. A part taken out of the assembly keeps its sizes. */
export function readReference(fields: Html.SubmitPayload["fields"], before?: Reference): Reference | undefined {
	if (!fields.placed) {
		if (!before) return;
		const { up: _up, spin: _spin, also: _also, design: _design, ...sizes } = before;
		return { ...sizes, x: 0, y: 0, z: 0, unplaced: true };
	}
	const { width, depth, height, mesh, distance } = fields;
	const [first, ...also] = Array.from({ length: Number(fields.places) }, (_, i): Place => {
		const [up, spin] = [fields[`up${i}`], Number(fields[`spin${i}`])];
		return {
			x: Number(fields[`x${i}`]),
			y: Number(fields[`y${i}`]),
			z: Number(fields[`z${i}`]),
			...(up && up !== "top" && { up: up as NonNullable<Place["up"]> }),
			...(spin && { spin: spin as NonNullable<Place["spin"]> }),
		};
	});
	const face = faces.find(([id]) => id === fields.face)?.[0];
	const design = fields.design || before?.design;
	const holes = Array.from({ length: Number(fields.holes) }, (_, i) => ({
		x: Number(fields[`hx${i}`]),
		y: Number(fields[`hy${i}`]),
		diameter: Number(fields[`diameter${i}`]),
	}));
	return {
		width: +width,
		depth: +depth,
		height: +height,
		...first!,
		...(also.length && { also }),
		...(design && { design }),
		...(before?.below && { below: before.below }),
		holes,
		...(mesh && { mesh }),
		...(before?.ports && { ports: before.ports }),
		...(face && { access: { face, distance: +distance } }),
	};
}

export function referenceError({ width, depth, height, holes, access }: Reference) {
	if (!width || !depth || !height || access?.distance === 0) return "Enter a positive length.";
	for (const [i, { x, y, diameter }] of holes.entries()) {
		if (!diameter) return "Enter a positive diameter.";
		if (Math.min(x, y, width - x, depth - y) < diameter / 2) return "Keep the whole hole inside the part.";
		if (holes.some((other, j) => j < i && Math.hypot(x - other.x, y - other.y) < (diameter + other.diameter) / 2)) return "Holes must be separate.";
	}
}

const FileInput = Html.ref("StepFile", "input");
const Width = Html.ref("PartWidth", "input");
const Add = Html.ref("AddHole", "button");
const LastHole = Html.ref("LastHole", "input");
const AddPlace = Html.ref("AddPlace", "button");
const LastPlace = Html.ref("LastPlace", "input");
const Message = UiSchema.TaggedEnum({
	AddPlace: {},
	RemovePlace: { id: Schema.Number },
	Enabled: { enabled: Schema.Boolean },
	Face: { face: Schema.String },
	AddHole: {},
	RemoveHole: { id: Schema.Number },
	Choose: {},
	Picked: { file: Schema.instanceOf(File) },
	Imported: { model: Schema.NullOr(wire<Imported>()), error: Schema.String },
	Detach: {},
});
const Events = UiSchema.TaggedEnum({ Uploading: { busy: Schema.Boolean } });

export const ReferenceEditor = Html.component({
	name: "ReferenceEditor",
	props: Schema.Struct({
		initial: Schema.UndefinedOr(wire<Reference>()),
		/** The designs of the project, and which of them the part is in, if that is known. */
		designs: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
		design: Schema.UndefinedOr(Schema.String),
	}),
	model: Schema.Struct({
		enabled: Schema.Boolean,
		face: Schema.String,
		places: Schema.Array(Schema.Number),
		nextPlace: Schema.Number,
		holes: Schema.Array(Schema.Number),
		next: Schema.Number,
		mesh: Schema.String,
		imported: Schema.NullOr(wire<Imported>()),
		busy: Schema.Boolean,
		error: Schema.String,
	}),
	message: Message,
	events: Events,
	restore: false,
}).make({
	init: ({ props: { initial } }) => ({
		enabled: !!initial && !initial.unplaced,
		face: initial?.access?.face ?? "",
		places: placesOf(initial?.unplaced ? NOWHERE : (initial ?? NOWHERE)).map((_, i) => i),
		nextPlace: Math.max(1, placesOf(initial ?? NOWHERE).length),
		holes: initial?.holes.map((_, i) => i) ?? [],
		next: initial?.holes.length ?? 0,
		mesh: initial?.mesh ?? "",
		imported: null,
		busy: false,
		error: "",
	}),
	update: {
		Enabled: ($, { enabled }) =>
			!enabled && $.model.busy
				? $.evolve({ enabled, busy: false })
						.run(Command.interrupt(ImportStep))
						.emit(Events.Uploading({ busy: false }))
				: $.evolve({ enabled }),
		Face: ($, { face }) => $.evolve({ face }),
		AddPlace: ($) =>
			$.evolve({ places: [...$.model.places, $.model.nextPlace], nextPlace: $.model.nextPlace + 1 }).run(
				HtmlCommand.Focus.make({ ref: LastPlace }).pipe(Command.asNoop),
			),
		RemovePlace: ($, { id }) =>
			$.evolve({ places: $.model.places.filter((n) => n !== id) }).run(HtmlCommand.Focus.make({ ref: AddPlace }).pipe(Command.asNoop)),
		AddHole: ($) =>
			$.evolve({ holes: [...$.model.holes, $.model.next], next: $.model.next + 1 }).run(HtmlCommand.Focus.make({ ref: LastHole }).pipe(Command.asNoop)),
		RemoveHole: ($, { id }) => $.evolve({ holes: $.model.holes.filter((n) => n !== id) }).run(HtmlCommand.Focus.make({ ref: Add }).pipe(Command.asNoop)),
		Choose: ($) => $.run(HtmlCommand.ShowPicker.make({ ref: FileInput }).pipe(Command.asNoop)),
		Picked: ($, { file }) => {
			if (!/\.(step|stp)$/i.test(file.name) || file.size > 16 * 1024 * 1024) return $.evolve({ error: "Choose a .step or .stp file up to 16 MB." });
			return $.evolve({ busy: true, error: "" })
				.run(ImportStep.make({ file }).pipe(Command.map((result) => Message.Imported(result))))
				.emit(Events.Uploading({ busy: true }));
		},
		Imported: ($, { model, error }) =>
			$.evolve({ busy: false, error, ...(model && { imported: model, mesh: model.mesh }) }).emit(Events.Uploading({ busy: false })),
		Detach: ($) => $.evolve({ mesh: "", error: "" }).run(HtmlCommand.Focus.make({ ref: Width }).pipe(Command.asNoop)),
	},
	view: (h, { enabled, face, places, holes, mesh, imported, busy, error }) => {
		const { initial, designs, design } = h.props;
		// With one design there is nothing to choose, unless the part was in another that has left the project.
		const [only] = designs.length === 1 && !(initial?.design && !design) ? designs : [];
		const sizes = imported ?? initial;
		const known = placesOf(initial ?? NOWHERE);
		const dimension = (name: string, value?: number, position = false) =>
			h.input.attrs({
				type: "number",
				name,
				value: value?.toString(),
				required: "",
				step: "any",
				min: position ? "-10000" : "0",
				max: "10000",
				inputmode: position ? undefined : "decimal",
			});
		const size = (name: "width" | "depth" | "height") => dimension(name, sizes?.[name]).attr("readonly", mesh || busy ? "" : undefined);
		return h.div.class("project-fields").children(
			h.label.class("reference-toggle").children(
				h.input
					.attrs({ type: "checkbox", name: "placed" })
					.checked(enabled)
					.on("change", ({ checked }) => Message.Enabled({ enabled: checked })),
				"Place in the design",
			),
			h.fieldset
				.class("reference-fields")
				.disabled(!enabled)
				.attr("hidden", enabled ? undefined : "")
				.children(
					h.input.attrs({ type: "hidden", name: "mesh", value: mesh }),
					h.input.attrs({ type: "hidden", name: "holes", value: String(holes.length) }),
					h.div.class("reference-header").children(
						"Size (mm)",
						h.input
							.ref(FileInput)
							.attrs({ type: "file", hidden: "", accept: ".step,.stp", "aria-label": "STEP file" })
							.value("")
							.on("change", ({ files: [file] }) => (file ? Message.Picked({ file }) : undefined)),
						h.button
							.class("text-button")
							.attr("type", "button")
							.disabled(busy)
							.on("click", () => Message.Choose())
							.children(busy ? "Reading STEP…" : mesh ? "Replace STEP" : "Import STEP"),
						mesh &&
							h.button
								.class("text-button")
								.attr("type", "button")
								.disabled(busy)
								.on("click", () => Message.Detach())
								.children("Detach STEP"),
					),
					h.p
						.class("meta")
						.attr("role", "status")
						.children(mesh && "STEP file attached. The part is checked as a plain box with the holes you enter."),
					h.p.class("note-error").attr("role", "alert").children(error),
					h.div
						.key("size-" + mesh)
						.class("reference-row")
						.children(
							h.label.children("Width", size("width").ref(Width)),
							h.label.children("Depth", size("depth")),
							h.label.children("Height", size("height")),
						),
					only
						? h.input.attrs({ type: "hidden", name: "design", value: only.id })
						: designs.length > 0 &&
								h.div.class("reference-row").children(
									h.label.children(
										"Sits in",
										h.select.attrs({ name: "design", required: "" }).children(
											[{ id: "", name: "Choose a design" }, ...designs].map(({ id, name }) =>
												h.option
													.key("in-" + id)
													.attrs({ value: id, selected: id === (design ?? "") ? "" : undefined })
													.children(name),
											),
										),
									),
								),
					h.input.attrs({ type: "hidden", name: "places", value: String(places.length) }),
					h.div.class("reference-header").children(
						"Position (mm)",
						h.button
							.ref(AddPlace)
							.class("text-button")
							.attr("type", "button")
							.disabled(places.length >= 200)
							.on("click", () => Message.AddPlace())
							.children("Place another"),
					),
					h.p.class("meta").children("Where its front left bottom corner sits in the design, once it is turned."),
					h.div.class("reference-places").children(
						places.map((id, i) => {
							const at = known[id];
							const x = dimension(`x${i}`, at?.x ?? (id ? undefined : 0), true);
							const select = (label: string, name: string, chosen: string, options: readonly (readonly [string, string])[]) =>
								h.label.children(
									label,
									h.select.attr("name", name).children(
										options.map(([value, text]) =>
											h.option
												.key(value)
												.attrs({ value, selected: value === chosen ? "" : undefined })
												.children(text),
										),
									),
								);
							return h.div
								.key(String(id))
								.class("reference-place")
								.attrs({ role: "group", "aria-label": `Place ${i + 1}` })
								.children(
									// The check names them the same way.
									places.length > 1 && h.strong(`No. ${i + 1}`),
									h.div
										.class("reference-row")
										.children(
											h.label.children("X", i && i === places.length - 1 ? x.ref(LastPlace) : x),
											h.label.children("Y", dimension(`y${i}`, at?.y ?? (id ? undefined : 0), true)),
											h.label.children("Z", dimension(`z${i}`, at?.z ?? known.at(-1)?.z ?? 0, true)),
										),
									h.div.class("reference-row").children(
										select("Facing up", `up${i}`, at?.up ?? "top", SIDES),
										select("Turned", `spin${i}`, String(at?.spin ?? 0), [
											["0", "Not turned"],
											["90", "90° left"],
											["180", "180°"],
											["270", "90° right"],
										]),
										places.length > 1 &&
											h.button
												.class("icon-button")
												.attrs({ type: "button", "aria-label": `Remove place ${i + 1}` })
												.on("click", () => Message.RemovePlace({ id }))
												.children("×"),
									),
								);
						}),
					),
					h.div.class("reference-header").children(
						"Mounting holes",
						h.button
							.ref(Add)
							.class("text-button")
							.attr("type", "button")
							.disabled(holes.length >= 64)
							.on("click", () => Message.AddHole())
							.children("Add hole"),
					),
					h.div.class("reference-holes").children(
						holes.map((id, i) => {
							const hole = initial?.holes[id];
							const x = dimension(`hx${i}`, hole?.x);
							return h.div
								.key(String(id))
								.class("reference-row")
								.children(
									h.label.children("Hole X", i === holes.length - 1 ? x.ref(LastHole) : x),
									h.label.children("Hole Y", dimension(`hy${i}`, hole?.y)),
									h.label.children("Diameter", dimension(`diameter${i}`, hole?.diameter)),
									h.button
										.class("icon-button")
										.attrs({ type: "button", "aria-label": "Remove hole" })
										.on("click", () => Message.RemoveHole({ id }))
										.children("×"),
								);
						}),
					),
					h.p.class("meta").children("Measure hole centres from the part’s front left corner."),
					h.strong("Space to unplug (mm)"),
					h.div.class("reference-row").children(
						h.label.children(
							"Side to keep free",
							h.select
								.attr("name", "face")
								.value(face)
								.on("change", ({ value }) => Message.Face({ face: value }))
								.children(faces.map(([value, label]) => h.option.key(label).attr("value", value).children(label))),
						),
						h.label.children("Distance", dimension("distance", initial?.access?.distance).disabled(!face)),
					),
				),
		);
	},
});

import { Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import type { Reference } from "../../src/api.ts";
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

/** The surrounding part form submits only enabled reference fields. */
export function readReference(fields: Html.SubmitPayload["fields"]): Reference | undefined {
	if (!fields.placed) return;
	const { width, depth, height, x, y, z, mesh, distance } = fields;
	const face = faces.find(([id]) => id === fields.face)?.[0];
	const holes = Array.from({ length: Number(fields.holes) }, (_, i) => ({
		x: Number(fields[`hx${i}`]),
		y: Number(fields[`hy${i}`]),
		diameter: Number(fields[`diameter${i}`]),
	}));
	return {
		width: +width,
		depth: +depth,
		height: +height,
		x: +x,
		y: +y,
		z: +z,
		holes,
		...(mesh && { mesh }),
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
const Message = UiSchema.TaggedEnum({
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
	props: Schema.Struct({ initial: Schema.UndefinedOr(wire<Reference>()) }),
	model: Schema.Struct({
		enabled: Schema.Boolean,
		face: Schema.String,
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
		enabled: !!initial,
		face: initial?.access?.face ?? "",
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
	view: (h, { enabled, face, holes, mesh, imported, busy, error }) => {
		const { initial } = h.props;
		const sizes = imported ?? initial;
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
				"Place in assembly",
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
						.children(mesh && "STEP attached. Checks use its bounding box and the holes you enter."),
					h.p.class("note-error").attr("role", "alert").children(error),
					h.div
						.key("size-" + mesh)
						.class("reference-row")
						.children(
							h.label.children("Width", size("width").ref(Width)),
							h.label.children("Depth", size("depth")),
							h.label.children("Height", size("height")),
						),
					h.p.class("meta").children("Position the front left bottom corner in the design’s coordinates (mm)."),
					h.div
						.class("reference-row")
						.children((["x", "y", "z"] as const).map((axis) => h.label.key(axis).children(axis.toUpperCase(), dimension(axis, initial?.[axis] ?? 0, true)))),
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
							"Access face",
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

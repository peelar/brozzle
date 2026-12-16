import type { PurchasedPart, Reference } from "../../src/api.ts";
import { accessBox } from "../../src/assembly.ts";
import { loadReferences, stepImport } from "./reference-import.ts";
import "./reference.css";

function element<T extends keyof HTMLElementTagNameMap>(tag: T, className = "", text = "") {
	const node = document.createElement(tag);
	node.className = className;
	node.textContent = text;
	return node;
}

function dimension(parent: HTMLElement, label: string, value?: number, position = false) {
	const field = element("label", "", label);
	const input = element("input");
	input.type = "number";
	input.step = "any";
	input.max = "10000";
	input.min = position ? "-10000" : "0";
	if (!position) input.inputMode = "decimal";
	input.required = true;
	if (value !== undefined) input.valueAsNumber = value;
	field.append(input);
	parent.append(field);
	return input;
}

/** All fields are part of the surrounding purchased part form. */
export function referenceEditor(parent: HTMLElement, initial?: Reference): () => Reference | undefined {
	const toggle = element("label", "reference-toggle");
	const enabled = element("input");
	enabled.type = "checkbox";
	enabled.checked = !!initial;
	toggle.append(enabled, "Place in assembly");
	const fields = element("fieldset", "reference-fields");
	const sizes = element("div", "reference-row");
	const width = dimension(sizes, "Width", initial?.width);
	const depth = dimension(sizes, "Depth", initial?.depth);
	const height = dimension(sizes, "Height", initial?.height);
	const positions = element("div", "reference-row");
	const x = dimension(positions, "X", initial?.x ?? 0, true);
	const y = dimension(positions, "Y", initial?.y ?? 0, true);
	const z = dimension(positions, "Z", initial?.z ?? 0, true);
	const holes = element("div", "reference-holes");
	const add = element("button", "pin-toggle", "Add hole");
	add.type = "button";
	const rows = new Set<{ x: HTMLInputElement; y: HTMLInputElement; diameter: HTMLInputElement }>();
	const readHoles = () => Array.from(rows, row => ({
		x: row.x.valueAsNumber, y: row.y.valueAsNumber, diameter: row.diameter.valueAsNumber,
	}));

	function validate() {
		for (const input of [width, depth, height, distance]) {
			input.setCustomValidity(input.valueAsNumber === 0 ? "Enter a positive length." : "");
		}
		const values = readHoles();
		Array.from(rows).forEach(({ diameter }, i) => {
			const { x, y, diameter: d } = values[i]!;
			const margin = Math.min(x, y, width.valueAsNumber - x, depth.valueAsNumber - y);
			const overlap = values.some((other, j) => j < i && Math.hypot(x - other.x, y - other.y) < (d + other.diameter) / 2);
			diameter.setCustomValidity(d === 0 ? "Enter a positive diameter." : margin < d / 2 ? "Keep the whole hole inside the part." : overlap ? "Holes must be separate." : "");
		});
		add.disabled = rows.size >= 64;
	}
	function addHole(hole?: Reference["holes"][number]) {
		const row = element("div", "reference-row");
		const inputs = {
			x: dimension(row, "Hole X", hole?.x),
			y: dimension(row, "Hole Y", hole?.y),
			diameter: dimension(row, "Diameter", hole?.diameter),
		};
		const remove = element("button", "icon-button", "×");
		remove.type = "button";
		remove.setAttribute("aria-label", "Remove hole");
		remove.onclick = () => {
			row.remove();
			rows.delete(inputs);
			validate();
			add.focus();
		};
		rows.add(inputs);
		row.append(remove);
		holes.append(row);
		if (!hole) inputs.x.focus();
		validate();
	}
	add.onclick = () => addHole();

	const access = element("div", "reference-row");
	const label = element("label", "", "Access face");
	const face = element("select");
	for (const [value, name] of [
		["", "None"], ["front", "Front (−Y)"], ["back", "Back (+Y)"], ["left", "Left (−X)"],
		["right", "Right (+X)"], ["top", "Top (+Z)"], ["bottom", "Bottom (−Z)"],
	] as const) face.add(new Option(name, value));
	face.value = initial?.access?.face ?? "";
	label.append(face);
	access.append(label);
	const distance = dimension(access, "Distance", initial?.access?.distance);
	const update = () => {
		fields.hidden = fields.disabled = !enabled.checked;
		distance.disabled = !face.value;
		validate();
	};
	enabled.onchange = face.onchange = update;
	fields.oninput = validate;
	const sizeHeader = element("div", "reference-header", "Size (mm)");
	const holeHeader = element("div", "reference-header", "Mounting holes");
	holeHeader.append(add);
	fields.append(
		sizeHeader, sizes,
		element("p", "meta", "Position the front left bottom corner in the design’s coordinates (mm)."), positions,
		holeHeader, holes,
		element("p", "meta", "Measure hole centres from the part’s front left corner."),
		element("strong", "", "Space to unplug (mm)"), access,
	);
	parent.append(toggle, fields);
	const imported = stepImport(sizeHeader, enabled, { width, depth, height }, initial?.mesh, validate);
	initial?.holes.forEach(addHole);
	update();
	return () => enabled.checked ? {
		...imported(),
		width: width.valueAsNumber, depth: depth.valueAsNumber, height: height.valueAsNumber,
		x: x.valueAsNumber, y: y.valueAsNumber, z: z.valueAsNumber, holes: readHoles(),
		...(face.value && { access: { face: face.value as NonNullable<Reference["access"]>["face"], distance: distance.valueAsNumber } }),
	} : undefined;
}

const palette = ["#32b599", "#608de3", "#f38c46", "#b487dd", "#8cb82a"];

export function assemblyViewer(parent: HTMLElement, stl: Uint8Array, parts: PurchasedPart[]): () => void {
	const root = element("div", "reference-view");
	const frame = element("div", "model-view");
	const canvas = element("canvas");
	canvas.setAttribute("role", "img");
	canvas.setAttribute("aria-label", "Assembly");
	const reset = element("button", "pin-toggle", "Reset view");
	reset.type = "button";
	const legend = element("div", "reference-legend");
	const failure = element("p", "model-view-failed", "This browser can’t show 3D.");
	frame.append(canvas, failure, reset);
	root.append(frame, legend);
	parent.append(root);

	const overlays = parts.filter(part => part.reference).flatMap(({ name, reference }, index) => {
		const shape = reference!;
		const path = accessBox(shape);
		return [
			{ shape, color: palette[index % palette.length]!, name, access: false },
			...(path ? [{ shape: path, color: "#e34783", name: name + " access", access: true }] : []),
		];
	});
	const controller = new AbortController();
	let viewer: import("./viewer.ts").Viewer | undefined;
	const models = overlays.filter(layer => layer.shape.mesh);
	if (models.length) root.append(element("p", "meta", "STEP checks use bounding boxes and the holes you entered."));
	void Promise.all([import("./viewer.ts"), loadReferences(models.map(model => model.shape), controller.signal)]).then(([{ createViewer }, files]) => {
		if (controller.signal.aborted) return;
		const missing = models.filter(layer => !files.has(layer.shape.mesh!));
		if (missing.length) root.append(element("p", "note-error", "Showing boxes for unavailable STEP files. " + missing.map(layer => layer.name).join(", ")));
		viewer = createViewer(canvas, overlays, files);
		canvas.dataset.imports = String(models.length - missing.length);
		viewer.show(stl, true);
		reset.onclick = canvas.ondblclick = viewer.fit;
		for (const [index, layer] of [{ name: "Print", color: "var(--accent)" }, ...overlays].entries()) {
			const button = element("button", "", layer.name);
			button.type = "button";
			button.style.setProperty("--swatch", layer.color);
			button.setAttribute("aria-pressed", "true");
			button.onclick = () => {
				const visible = button.getAttribute("aria-pressed") !== "true";
				viewer?.setVisible(index, visible);
				button.setAttribute("aria-pressed", String(visible));
			};
			legend.append(button);
		}
	}).catch(() => {
		canvas.dataset.failed = "";
		reset.hidden = true;
	});
	return () => {
		controller.abort();
		viewer?.close();
		root.remove();
	};
}

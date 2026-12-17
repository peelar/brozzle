import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";
import type { SavedVersion } from "../../src/api.ts";
import type { MeshReport, RemixPreview, RemixRequest, RemixTarget } from "../../src/remix-types.ts";
import { newId } from "./insecure.ts";
import { AppRoute, post, StudioDef } from "./studio.ts";
import { Blank, IconLink, size } from "./ui.ts";
import type { Viewer } from "./viewer.ts";

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", style = "") => {
	const el = document.createElement(tag);
	el.textContent = text;
	el.className = style;
	return el;
};
const button = (text: string, style = "button") => Object.assign(node("button", text, style), { type: "button" });
const field = (text: string, input: HTMLElement) => {
	const label = node("label", text, "field");
	label.append(input);
	return label;
};
const numeric = (value: number) => Object.assign(node("input"), { type: "number", step: "any", required: true, value: String(value) });
const fromBase64 = (value: string) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const address = (design: string, v: number) => AppRoute.Design.href({ params: { id: design }, search: { v } });

// Use the recognised outline and measured centres. The dashed circle marks the old position.
function drawing(report: MeshReport, selected: number, x: number, y: number, diameter: number) {
	const canvas = node("canvas");
	canvas.width = 920;
	canvas.height = 400;
	canvas.setAttribute("role", "img");
	canvas.setAttribute("aria-label", "Top view of the plate. Selected hole at X " + x + ", Y " + y + ", diameter " + diameter + " mm.");
	const ctx = canvas.getContext("2d")!;
	const p = report.plate!;
	const s = Math.min(780 / p.width, 290 / p.depth);
	const left = 460 - p.width * s / 2, bottom = 181 + p.depth * s / 2;
	ctx.lineWidth = 4;
	ctx.strokeStyle = "#22221f";
	ctx.fillStyle = "#ffd21f";
	ctx.fillRect(left, bottom - p.depth * s, p.width * s, p.depth * s);
	ctx.strokeRect(left, bottom - p.depth * s, p.width * s, p.depth * s);
	function circle(cx: number, cy: number, d: number, fill?: string) {
		ctx.beginPath();
		ctx.arc(left + (cx - p.x) * s, bottom - (cy - p.y) * s, d * s / 2, 0, Math.PI * 2);
		if (fill) { ctx.fillStyle = fill; ctx.fill(); }
		ctx.stroke();
	}
	report.holes.forEach((hole, index) => {
		if (index !== selected) circle(hole.x, hole.y, hole.diameter, "#fffdf6");
	});
	const old = report.holes[selected]!;
	ctx.setLineDash([9, 7]);
	circle(old.x, old.y, old.diameter);
	ctx.setLineDash([]);
	if ([x,y,diameter].every(Number.isFinite) && diameter > 0) circle(x, y, diameter, "#ff70a9");
	ctx.font = "bold 30px Archivo, sans-serif";
	ctx.fillStyle = "#22221f";
	ctx.textAlign = "center";
	ctx.fillText("Top view  ·  " + size(report.size), 460, 379);
	return canvas;
}

function editor(root: HTMLElement, design?: string, version?: number) {
	const controller = new AbortController();
	const { signal } = controller;
	let viewer: Viewer | undefined;
	const dispose = () => { controller.abort(); viewer?.close(); };
	const pick = button("Choose STL", "button primary");
	const upload = node("div", "", "step");
	const work = node("div", "", "remix-work");
	const status = node("p", "", "meta");
	status.setAttribute("role", "status");
	const error = node("p", "", "note-error");
	error.setAttribute("role", "alert");
	root.append(upload, status, work, error);
	async function inspect(target: RemixTarget, title: string) {
		work.replaceChildren();
		error.textContent = "";
		status.textContent = "Inspecting mesh…";
		try {
			const report = await post<MeshReport>("remix/inspect", target, signal);
			if (signal.aborted) return;
			status.textContent = "";
			const visual = node("div", "", "remix-visual");
			const scene = node("div", "", "model-view");
			const canvas = node("canvas");
			canvas.setAttribute("aria-label", "Mesh preview");
			canvas.setAttribute("role", "img");
			scene.append(canvas);
			const diagram = node("div", "", "remix-diagram");
			const caption = node("p", "Original · " + size(report.size), "meta");
			visual.append(scene, caption, diagram);
			const controls = node("div", "", "remix-controls");
			work.append(visual, controls);
			const problems = [report.duplicates && report.duplicates + " duplicate", report.degenerate && report.degenerate + " degenerate",
				report.flipped && report.flipped + " reversed"].filter(Boolean);
			controls.append(node("h2", title, "tag"), node("p", report.triangles.toLocaleString() + " triangles · " +
				(report.closed ? "One closed shell" : report.openEdges + " open edges · " + report.nonManifold + " non-manifold edges"), "meta"));
			const original = "stl" in target ? fromBase64(target.stl) : await fetch("/api/designs/" + target.design + "/v" + target.version + "/model.stl", { signal })
				.then(async response => {
					if (!response.ok) throw new Error("Couldn’t open this version.");
					return new Uint8Array(await response.arrayBuffer());
				});
			const { createViewer } = await import("./viewer.ts");
			if (signal.aborted) return;
			try {
				viewer = createViewer(canvas);
				viewer.show(original, true);
			} catch { scene.replaceChildren(node("p", "3D preview unavailable in this browser.")); }
			if (!report.closed) {
				controls.append(node("p", "This mesh needs manual repair. Choose one closed shell to avoid losing surfaces or filling cavities."));
				return;
			}
			const form = node("form", "", "fields");
			const operation = node("select");
			if (report.canRepair) {
				operation.add(new Option("Repair faces", "repair"));
				controls.append(node("p", "Faces to correct · " + problems.join(", ")));
			} else {
				if (report.holes.length) operation.add(new Option("Move or resize a hole", "hole"));
				else controls.append(node("p", "Hole editing is available on rectangular plates with round through-holes.", "meta"));
				operation.add(new Option("Scale uniformly", "scale"));
			}
			const fields = node("div", "", "fields");
			const preview = node("button", "Preview changes", "button primary");
			const result = node("div", "", "fields");
			form.append(field("Operation", operation), fields, preview);
			controls.append(form, result);
			const hole = node("select");
			report.holes.forEach((h, i) => hole.add(new Option("Hole " + (i + 1) + " · X " + h.x + " · Y " + h.y, String(i))));
			const x = numeric(0), y = numeric(0), diameter = numeric(0), percent = numeric(100);
			diameter.min = "0.2";
			percent.min = "1";
			percent.max = "1000";
			let shown = false;
			const reset = () => {
				error.textContent = "";
				if (shown) {
					viewer?.show(original, true);
					caption.textContent = "Original · " + size(report.size);
					shown = false;
				}
				result.replaceChildren();
				diagram.replaceChildren();
				if (operation.value === "hole") diagram.append(drawing(report, hole.selectedIndex, x.valueAsNumber, y.valueAsNumber, diameter.valueAsNumber));
			};
			const update = () => {
				fields.replaceChildren();
				if (operation.value === "scale") fields.append(field("Scale (%)", percent));
				if (operation.value === "hole") {
					const selected = report.holes[hole.selectedIndex]!;
					x.valueAsNumber = selected.x;
					y.valueAsNumber = selected.y;
					diameter.valueAsNumber = selected.diameter;
					const row = node("div", "", "remix-row");
					row.append(field("X", x), field("Y", y), field("Diameter", diameter));
					fields.append(field("Through-hole", hole), node("p", "Centre in model coordinates · mm", "meta"), row);
				}
				reset();
			};
			operation.onchange = hole.onchange = update;
			form.oninput = reset;
			update();
			form.onsubmit = async e => {
				e.preventDefault();
				if (preview.disabled) return;
				reset();
				const body: RemixRequest = operation.value === "hole" ? { ...target, operation: "hole", hole: hole.selectedIndex,
					x: x.valueAsNumber, y: y.valueAsNumber, diameter: diameter.valueAsNumber } :
					operation.value === "repair" ? { ...target, operation: "repair" } : { ...target, operation: "scale", percent: percent.valueAsNumber };
				const lock = (busy: boolean) => { for (const control of [pick, operation, hole, x, y, diameter, percent, preview]) control.disabled = busy; };
				lock(true);
				preview.textContent = "Building…";
				try {
					const proposed = await post<RemixPreview>("remix/preview", body, signal);
					if (signal.aborted) return;
					const bytes = fromBase64(proposed.stl);
					const compare = button("Show original", "pin-toggle");
					let after = true;
					const show = () => {
						viewer?.show(after ? bytes : original, body.operation === "scale");
						caption.textContent = after ? "Preview · " + size(proposed.report.size) : "Original · " + size(report.size);
						compare.textContent = after ? "Show original" : "Show preview";
					};
					shown = true;
					show();
					compare.onclick = () => { after = !after; show(); };
					const name = Object.assign(node("input"), { value: title.slice(0, 68) + ({ repair: " repaired", scale: " scaled", hole: " new hole" } as const)[body.operation], maxLength: 80, required: true });
					const save = button("Save a copy", "button primary");
					let request = newId();
					name.oninput = () => { request = newId(); };
					save.onclick = async () => {
						if (!name.reportValidity() || save.disabled) return;
						lock(true);
						name.disabled = save.disabled = true;
						error.textContent = "";
						try {
							const saved = await post<SavedVersion>("remix/save", { ...body, hash: proposed.hash, name: name.value.trim(), request }, signal);
							if (!signal.aborted) location.assign(address(saved.design, saved.version));
						} catch (reason) {
							lock(false);
							name.disabled = save.disabled = false;
							error.textContent = (reason as Error).message;
						}
					};
					result.append(node("strong", proposed.note), compare, field("New design name", name), save);
				} catch (reason) { error.textContent = (reason as Error).message; }
				finally { preview.textContent = "Preview changes"; lock(false); }
			};
		} catch (reason) {
			status.textContent = "";
			error.textContent = (reason as Error).message;
		}
	}
	if (design && version) void inspect({ design, version }, design.replaceAll("-", " ") + " v" + version);
	else {
		const file = Object.assign(node("input"), { type: "file", accept: ".stl", hidden: true });
		file.setAttribute("aria-label", "Binary STL");
		pick.onclick = () => file.click();
		upload.append(node("p", "Inspect a binary STL up to 8 MB in this studio. Save changes as a new design."), file, pick);
		file.onchange = async () => {
			const chosen = file.files?.[0];
			if (!chosen || pick.disabled) return;
			file.value = "";
			viewer?.close();
			viewer = undefined;
			work.replaceChildren();
			if (!/\.stl$/i.test(chosen.name) || chosen.size > 8388608) { error.textContent = "Choose a binary STL up to 8 MB."; return; }
			pick.disabled = true;
			try {
				const data = new Uint8Array(await chosen.arrayBuffer());
				let raw = "";
				for (let i = 0; i < data.length; i += 32768) raw += String.fromCharCode(...data.subarray(i, i + 32768));
				if (!signal.aborted) await inspect({ stl: btoa(raw) }, chosen.name.slice(0, -4));
			} catch { error.textContent = "Couldn’t read this file. Choose an STL again."; }
			finally { pick.disabled = false; }
		};
	}
	return dispose;
}

const Edit = Mount.make("Remix", { args: { design: Schema.optional(Schema.String), version: Schema.optional(Schema.Number) } },
	(root: HTMLElement, { design, version }) => Effect.gen(function* () {
		const dispose = editor(root, design, version);
		yield* Effect.addFinalizer(() => Effect.sync(dispose));
		return yield* Effect.never;
	}));

export const remixPage = StudioDef.fragment((h, connected: boolean | undefined, design?: string, version?: number) =>
	h.main.class("page remix").children(
		h.header.class("bar").children(
			IconLink(h, { icon: "back", label: "Back", href: design && version ? address(design, version) : AppRoute.Open.href() }),
			h.h1.class("tag").children(design && version ? "Scale or move a hole" : "Repair an STL"),
		),
		connected === undefined ? false : !connected ? Blank(h, "Studio required", "Connect to a studio to repair or change a mesh.") :
			h.div.key(design + "/" + version).class("remix-root").onMount(Edit({ ...(design && { design }), ...(version && { version }) })),
	),
);

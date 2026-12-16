import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { DimensionRequest } from "../../src/api.ts";
import { mountPhoto, photoMeasure } from "./photo.ts";
import { type Message, post, wire } from "./studio.ts";

type Axis = DimensionRequest["fields"][number]["axis"];
type Point = [number, number];

// A size guide, not the finished CAD. Keep the camera fixed as dimensions change.
function sketch(canvas: HTMLCanvasElement, part: DimensionRequest, values: number[], active: number) {
	const ctx = canvas.getContext("2d")!;
	const index = (axis: Axis) => part.fields.findIndex((f) => f.axis === axis);
	const mm = (axis: Axis, fallback: number) => values[index(axis)] ?? fallback;
	const round = part.shape === "cylinder" || part.shape === "tube";
	const w = round ? mm("diameter", mm("width", 50)) : mm("width", 80);
	const d = round ? w : mm("depth", w * 0.65);
	const h = mm("height", w * (part.shape === "bracket" ? 0.8 : 0.45));
	const wall = Math.min(mm("wall", Math.min(w, d, h) * 0.16), Math.min(w, d, h) * 0.46);
	const scale = Math.min(206 / (0.86 * w + 0.56 * d), 120 / (h + 0.32 * w + 0.48 * d));
	const project = (x: number, y: number, z: number): Point => [
		160 + (0.86 * (x - w / 2) - 0.56 * (y - d / 2)) * scale,
		94 + (0.32 * (x - w / 2) + 0.48 * (y - d / 2) - (z - h / 2)) * scale,
	];
	ctx.setTransform(2, 0, 0, 2, 0, 0);
	ctx.clearRect(0, 0, 320, 200);
	ctx.lineJoin = "round";
	ctx.lineWidth = 1.3;
	ctx.strokeStyle = "#272520";
	const face = (color: string, points: Point[]) => {
		ctx.beginPath();
		for (const point of points) ctx.lineTo(...point);
		ctx.closePath();
		ctx.fillStyle = color;
		ctx.fill();
		ctx.stroke();
	};
	const slab = (x: number, y: number, a: number, b: number, z: number, top: number) => {
		const p = (i: number, j: number, k: number) => project(x + i, y + j, k);
		face("#c99619", [p(a, 0, z), p(a, b, z), p(a, b, top), p(a, 0, top)]);
		face("#ffca3b", [p(0, b, z), p(a, b, z), p(a, b, top), p(0, b, top)]);
		face("#ffe193", [p(0, 0, top), p(a, 0, top), p(a, b, top), p(0, b, top)]);
	};
	if (round) {
		const r = (scale * w) / 2;
		const [x, y] = project(w / 2, d / 2, h);
		const ellipse = (cy: number, radius: number, color: string) => {
			ctx.beginPath();
			ctx.ellipse(x, cy, radius, radius * 0.55, 0, 0, 2 * Math.PI);
			ctx.fillStyle = color;
			ctx.fill();
			ctx.stroke();
		};
		const bottom = y + h * scale;
		ctx.beginPath();
		ctx.moveTo(x - r, y);
		ctx.lineTo(x - r, bottom);
		ctx.ellipse(x, bottom, r, r * 0.55, 0, Math.PI, 0, true);
		ctx.lineTo(x + r, y);
		ctx.fillStyle = "#ffca3b";
		ctx.fill();
		ctx.stroke();
		ellipse(y, r, "#ffe193");
		if (part.shape === "tube") ellipse(y, Math.min(r * 0.98, (mm("bore", w - 2 * wall) * scale) / 2), "#805719");
	} else if (part.shape === "tray" || part.shape === "bracket") {
		slab(0, 0, w, d, 0, wall);
		slab(0, 0, w, wall, wall, h);
		if (part.shape === "tray") {
			slab(0, wall, wall, d - 2 * wall, wall, h);
			slab(w - wall, wall, wall, d - 2 * wall, wall, h);
			slab(0, d - wall, w, wall, wall, h);
		}
	} else slab(0, 0, w, d, 0, h);
	const guide = (axis: Axis, a: Point, b: Point, offset: number) => {
		const i = index(axis);
		if (i < 0) return;
		ctx.save();
		ctx.translate(a[0], a[1]);
		const dx = b[0] - a[0],
			dy = b[1] - a[1];
		const length = Math.hypot(dx, dy);
		ctx.rotate(Math.atan2(dy, dx));
		ctx.strokeStyle = ctx.fillStyle = active === i ? "#b12058" : "#282522";
		ctx.lineWidth = active === i ? 2 : 1;
		ctx.beginPath();
		ctx.moveTo(0, offset);
		ctx.lineTo(length, offset);
		for (const x of [0, length]) {
			ctx.moveTo(x, offset - 4);
			ctx.lineTo(x, offset + 4);
		}
		ctx.stroke();
		ctx.textAlign = "center";
		ctx.font = "bold 12px monospace";
		ctx.fillText((axis === "diameter" ? "Ø" : "") + values[i], length / 2, offset + (offset > 0 ? 14 : -6));
		ctx.restore();
	};
	if (round) {
		const [cx, cy] = project(w / 2, d / 2, h);
		const r = (w * scale) / 2;
		guide("diameter", [cx - r, cy - r * 0.55], [cx + r, cy - r * 0.55], -10);
		guide("height", [cx + r, cy + h * scale], [cx + r, cy], 15);
	} else {
		guide("width", project(0, d, 0), project(w, d, 0), 13);
		guide("depth", project(w, d, 0), project(w, 0, 0), 13);
		guide("height", project(0, d, 0), project(0, d, h), -13);
	}
}

const Measure = Mount.make("Measure", { args: { chat: Schema.String, part: wire<DimensionRequest>() } }, (form: HTMLFormElement, { chat, part }) =>
	Effect.gen(function* () {
		const inputs = Array.from(form.querySelectorAll<HTMLInputElement>(":scope > .sizes input"));
		const buttons = Array.from(form.querySelectorAll<HTMLButtonElement>(":scope > .actions button, :scope > .photo-open"));
		const error = form.querySelector(':scope > [role="alert"]')!;
		const canvas = form.querySelector("canvas")!;
		const values = () => inputs.map((field) => field.valueAsNumber);
		const draw = () => {
			const sizes = values().map((n, i) => (n > 0 && n <= 100000 ? n : part.fields[i]!.suggested));
			sketch(canvas, part, sizes, inputs.indexOf(document.activeElement as HTMLInputElement));
		};
		const controller = new AbortController();
		const { signal } = controller;
		const photoEstimates = mountPhoto(form, inputs, signal);
		const submit = async (e: SubmitEvent) => {
			e.preventDefault();
			if (buttons[0]!.disabled) return;
			const skip = e.submitter?.classList.contains("skip") ?? false;
			error.textContent = "";
			const sizes = values();
			const bore = sizes[part.fields.findIndex((f) => f.axis === "bore")];
			const diameter = sizes[part.fields.findIndex((f) => f.axis === "diameter")];
			if (!skip && bore !== undefined && diameter !== undefined && bore >= diameter) {
				error.textContent = "The bore must be smaller than the outside diameter.";
				return;
			}
			for (const b of buttons) b.disabled = true;
			try {
				await post("dimensions", { chat, task: part.task, values: skip ? [] : sizes, photoEstimates: skip ? [] : photoEstimates, skip }, signal);
			} catch (reason) {
				error.textContent = (reason as Error).message;
				for (const b of buttons) b.disabled = false;
			}
		};
		for (const type of ["input", "focusin", "focusout"]) form.addEventListener(type, draw, { signal });
		form.addEventListener("submit", submit, { signal });
		draw();
		yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()));
		return yield* Effect.never;
	}),
);

export const dimensionForm = (h: Html.H<typeof Message.Type>, chat: string, part: DimensionRequest) =>
	h.form
		.key(part.task)
		.class("measurements")
		.attr("aria-label", "Dimensions")
		.onMount(Measure({ chat, part }))
		.children(
			h.p.class("eyebrow").children("Dimensions · mm"),
			h.h3(part.title),
			h.canvas.attrs({ width: "640", height: "400", role: "img", "aria-label": "Approximate " + part.shape + " shape" }),
			h.p.class("meta").children("Rough shape only. Adjust the suggested sizes or skip to let Brozzle choose."),
			h.div
				.class("sizes")
				.children(
					part.fields.map(({ label, suggested }, i) =>
						h.label
							.key(String(i))
							.children(
								h.span.children(label, h.small.class("photo-label").attr("hidden", "").children(" · Estimate")),
								h.input.attrs({
									type: "number",
									min: "0.01",
									max: "100000",
									step: "any",
									required: "",
									inputmode: "decimal",
									value: String(suggested),
								}),
							),
					),
				),
			...photoMeasure(h, part),
			h.p.class("note-error").attr("role", "alert"),
			h.div
				.class("actions")
				.children(
					h.button.class("button primary").attr("type", "submit").children("Use dimensions"),
					h.button.class("button skip").attrs({ type: "submit", formnovalidate: "" }).children("Skip"),
				),
		);

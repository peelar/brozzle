import type { Html } from "effect/ui/html";
import type { DimensionRequest } from "../../src/api.ts";
import { findSquare } from "./photo-square.ts";
import { type Point, squarePlane } from "./photo-scale.ts";
import type { Message } from "./studio.ts";
import { Icon } from "./ui.ts";

export const photoMeasure = (h: Html.H<typeof Message.Type>, part: DimensionRequest) => [
	h.button.class("button photo-open").attr("type", "button").children(Icon(h, "photo"), "Measure from photo"),
	h.dialog.class("photo-measure").attr("aria-label", "Measure from photo").children(
		h.div.class("photo-row").children(
			h.h3.class("tag").children("Measure from photo"),
			h.button.class("icon-button photo-close").attrs({ type: "button", "aria-label": "Close" }).children(Icon(h, "close")),
		),
		h.p.class("photo-intro").children("Place a white paper square of known size on a darker surface beside the object. Keep both surfaces level and photograph them from above."),
		h.div.class("photo-row").children(
			h.label.children("Square side (mm)", h.input.attrs({ type: "number", form: "", step: "any", inputmode: "decimal", placeholder: "e.g. 50" })),
			h.label.children("Dimension", h.select.children(part.fields.map(({ object, label }, i) => h.option.key(String(i)).children(`${object} · ${label}`)))),
		),
		h.div.class("photo-work").attr("hidden", "").children(
			h.div.class("photo-row").children(
				h.p.class("photo-step").attr("role", "status"),
				h.button.class("pin-toggle photo-reset").attr("type", "button").children("Reset"),
			),
			h.canvas.attrs({ tabindex: "0", "aria-label": "Photo. Use arrows to move the crosshair, Shift for larger steps and Enter to mark a point." }),
			h.div.class("photo-row").children(
				h.button.class("icon-button photo-undo").attrs({ type: "button", "aria-label": "Undo point", title: "Undo point" }).children(Icon(h, "undo")),
				h.strong.class("photo-result").attr("aria-live", "polite"),
				h.button.class("button primary photo-use").attr("type", "button").children("Use estimate"),
			),
		),
		h.p.class("note-error").attr("role", "alert"),
		h.div.class("photo-row photo-files").children(
			h.input.attrs({ type: "file", accept: "image/*", capture: "environment", hidden: "" }),
			h.input.attrs({ type: "file", accept: "image/*", hidden: "" }),
			h.button.class("button primary photo-camera").attr("type", "button").children("Take photo"),
			h.button.class("button photo-library").attr("type", "button").children(Icon(h, "open"), "Choose photo"),
		),
		h.p.class("meta").children("The photo stays on this device. Check critical sizes by hand."),
	),
];

function annotate(canvas: HTMLCanvasElement, image: HTMLImageElement, points: Point[], cursor?: Point) {
	const ctx = canvas.getContext("2d")!;
	const scale = canvas.width / canvas.getBoundingClientRect().width;
	ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
	for (const [path, color] of [[points.slice(0, 4), "#ffd21f"], [points.slice(4), "#ff70a9"]] as const) {
		ctx.beginPath();
		for (const p of path) ctx.lineTo(p.x, p.y);
		if (path.length === 4) ctx.closePath();
		ctx.strokeStyle = "#1c1c19";
		ctx.lineWidth = 5 * scale;
		ctx.stroke();
		ctx.strokeStyle = ctx.fillStyle = color;
		ctx.lineWidth = 3 * scale;
		ctx.stroke();
		ctx.strokeStyle = "#1c1c19";
		ctx.lineWidth = 2 * scale;
		for (const p of path) {
			ctx.beginPath();
			ctx.arc(p.x, p.y, 6 * scale, 0, 2 * Math.PI);
			ctx.fill();
			ctx.stroke();
		}
	}
	if (cursor) {
		ctx.beginPath();
		ctx.moveTo(cursor.x - 12 * scale, cursor.y);
		ctx.lineTo(cursor.x + 12 * scale, cursor.y);
		ctx.moveTo(cursor.x, cursor.y - 12 * scale);
		ctx.lineTo(cursor.x, cursor.y + 12 * scale);
		ctx.strokeStyle = "#fff";
		ctx.stroke();
		ctx.lineWidth = scale;
		ctx.strokeStyle = "#111";
		ctx.stroke();
	}
}

export function mountPhoto(form: HTMLFormElement, inputs: HTMLInputElement[], signal: AbortSignal) {
	const photoEstimates = inputs.map(() => false);
	function mark(i: number, estimated: boolean) {
		photoEstimates[i] = estimated;
		inputs[i]!.parentElement!.querySelector<HTMLElement>(".photo-label")!.hidden = !estimated;
	}
	inputs.forEach((input, i) => input.addEventListener("input", () => mark(i, false), { signal }));
	const dialog = form.querySelector("dialog")!;
	const canvas = dialog.querySelector("canvas")!;
	const side = dialog.querySelector<HTMLInputElement>("input[type=number]")!;
	const dimension = dialog.querySelector("select")!;
	const step = dialog.querySelector(".photo-step")!;
	const result = dialog.querySelector(".photo-result")!;
	const error = dialog.querySelector(".note-error")!;
	const work = dialog.querySelector<HTMLElement>(".photo-work")!;
	const intro = dialog.querySelector<HTMLElement>(".photo-intro")!;
	const reset = dialog.querySelector<HTMLButtonElement>(".photo-reset")!;
	const undo = dialog.querySelector<HTMLButtonElement>(".photo-undo")!;
	const use = dialog.querySelector<HTMLButtonElement>(".photo-use")!;
	const points: Point[] = [];
	let image: HTMLImageElement | undefined;
	let cursor: Point | undefined;
	let estimate = 0;
	let dragging = -1;

	function update() {
		if (!image || !dialog.open) return;
		annotate(canvas, image, points, cursor);
		const n = points.length;
		const tooSmall = n >= 4 && points.slice(0, 4).some((p, index) => {
			const q = points[(index + 1) % 4]!;
			return Math.hypot(p.x - q.x, p.y - q.y) < Math.max(canvas.width, canvas.height) * 0.1;
		});
		const plane = n >= 4 && !tooSmall ? squarePlane(points) : undefined;
		const start = n >= 5 ? plane?.(points[4]!) : undefined;
		const end = n === 6 ? plane?.(points[5]!) : undefined;
		const length = start && end ? Math.hypot(start.x - end.x, start.y - end.y) * side.valueAsNumber : 0;
		estimate = Math.round(length * 10) / 10;
		reset.hidden = !n;
		undo.disabled = !n;
		use.disabled = !(estimate > 0 && estimate <= 100000);
		result.textContent = use.disabled ? "" : "≈ " + estimate + " mm";
		step.textContent = n < 4 ? `Tap the square’s corners in order (${n}/4).`
			: tooSmall ? "Use a larger square or move the camera closer."
			: !plane ? "Drag the points around the square in order."
			: n < 6 ? `Check the square, then mark the two ends (${n - 4}/2).`
			: !(side.valueAsNumber > 0) ? "Enter the length of one side of the square."
			: use.disabled ? "Try a larger square and a straighter view."
			: "Drag any point to refine the estimate.";
	}

	form.querySelector(".photo-open")!.addEventListener("click", () => {
		dialog.showModal();
		update();
	}, { signal });
	dialog.querySelector(".photo-close")!.addEventListener("click", () => dialog.close(), { signal });
	side.addEventListener("input", update, { signal });
	// Chat also accepts dropped files. A measurement photo belongs only to this dialog.
	let selection = 0;
	async function load(file: File) {
		const ticket = ++selection;
		error.textContent = "";
		const next = new Image();
		const url = URL.createObjectURL(file);
		try {
			next.src = url;
			await next.decode();
			if (ticket !== selection || signal.aborted || !dialog.open) return;
			image = next;
			const scale = Math.min(1, 2000 / Math.max(image.naturalWidth, image.naturalHeight));
			canvas.width = Math.round(image.naturalWidth * scale);
			canvas.height = Math.round(image.naturalHeight * scale);
			points.length = 0;
			// Corner detection is optional. A failed read must leave manual measurement usable.
			let corners: Point[] | undefined;
			try { corners = findSquare(image); } catch { /* Mark by hand. */ }
			if (corners) points.push(...corners.map(p => ({ x: p.x * canvas.width, y: p.y * canvas.height })));
			cursor = undefined;
			work.hidden = false;
			intro.hidden = true;
			update();
		} catch {
			if (ticket === selection) error.textContent = "Couldn’t open that photo. Try a JPEG or PNG.";
		} finally {
			URL.revokeObjectURL(url);
		}
	}
	for (const type of ["dragenter", "dragover", "drop"] as const) {
		window.addEventListener(type, (event) => {
			if (!dialog.open) return;
			event.stopPropagation();
			event.preventDefault();
			const file = event.dataTransfer?.files[0];
			if (type === "drop" && file) void load(file);
		}, { capture: true, signal });
	}
	const fileInputs = dialog.querySelectorAll<HTMLInputElement>("input[type=file]");
	for (const [index, selector] of [".photo-camera", ".photo-library"].entries()) {
		const input = fileInputs[index]!;
		dialog.querySelector(selector)!.addEventListener("click", () => input.click(), { signal });
		input.addEventListener("change", () => {
			const file = input.files?.[0];
			input.value = "";
			if (file) void load(file);
		}, { signal });
	}
	const clamp = (x: number, y: number) => ({ x: Math.min(canvas.width, Math.max(0, x)), y: Math.min(canvas.height, Math.max(0, y)) });
	const locate = (e: PointerEvent) => {
		const box = canvas.getBoundingClientRect();
		return clamp((e.clientX - box.left) * canvas.width / box.width, (e.clientY - box.top) * canvas.height / box.height);
	};
	canvas.addEventListener("pointerdown", (e) => {
		if (!e.isPrimary || e.button !== 0) return;
		const p = locate(e);
		const scale = canvas.width / canvas.getBoundingClientRect().width;
		dragging = points.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) <= 12 * scale);
		if (dragging < 0 && points.length < 6) dragging = points.push(p) - 1;
		canvas.setPointerCapture(e.pointerId);
		cursor = undefined;
		update();
	}, { signal });
	canvas.addEventListener("pointermove", (e) => {
		if (dragging < 0 || !canvas.hasPointerCapture(e.pointerId)) return;
		points[dragging] = locate(e);
		update();
	}, { signal });
	canvas.addEventListener("keydown", (e) => {
		const move = e.shiftKey ? 10 : 1;
		const { x, y } = cursor ?? clamp(canvas.width / 2, canvas.height / 2);
		switch (e.key) {
			case "ArrowLeft": cursor = clamp(x - move, y); break;
			case "ArrowRight": cursor = clamp(x + move, y); break;
			case "ArrowUp": cursor = clamp(x, y - move); break;
			case "ArrowDown": cursor = clamp(x, y + move); break;
			case "Enter": if (points.length < 6) points.push({ x, y }); break;
			default: return;
		}
		e.preventDefault();
		update();
	}, { signal });
	reset.addEventListener("click", () => {
		points.length = 0;
		cursor = undefined;
		update();
	}, { signal });
	undo.addEventListener("click", () => {
		points.pop();
		update();
	}, { signal });
	use.addEventListener("click", () => {
		const input = inputs[dimension.selectedIndex]!;
		input.valueAsNumber = estimate;
		dialog.close();
		input.focus();
		input.dispatchEvent(new Event("input", { bubbles: true }));
		mark(dimension.selectedIndex, true);
		points.length = 4;
	}, { signal });
	const resize = new ResizeObserver(update);
	resize.observe(canvas);
	signal.addEventListener("abort", () => resize.disconnect(), { once: true });
	return photoEstimates;
}

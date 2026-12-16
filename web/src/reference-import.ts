import type { Reference } from "../../src/api.ts";
import { post } from "./studio.ts";

type Imported = Pick<Reference, "width" | "depth" | "height"> & { mesh: string };

export function stepImport(
	header: HTMLElement,
	enabled: HTMLInputElement,
	sizes: Record<"width" | "depth" | "height", HTMLInputElement>,
	initial: string | undefined,
	validate: () => void,
) {
	const input = document.createElement("input");
	input.type = "file";
	input.hidden = true;
	input.accept = ".step,.stp";
	input.setAttribute("aria-label", "STEP file");
	const attach = document.createElement("button");
	const detach = document.createElement("button");
	attach.type = detach.type = "button";
	attach.className = detach.className = "pin-toggle";
	attach.onclick = () => input.click();
	detach.textContent = "Detach STEP";
	const status = document.createElement("p");
	status.className = "meta";
	status.setAttribute("role", "status");
	const error = document.createElement("p");
	error.className = "note-error";
	error.setAttribute("role", "alert");
	header.append(input, attach, detach);
	header.after(status, error);

	let mesh = initial;
	let upload: AbortController | undefined;
	function update() {
		for (const field of Object.values(sizes)) field.readOnly = !!mesh || !!upload;
		attach.disabled = detach.disabled = !!upload;
		attach.textContent = upload ? "Reading STEP…" : mesh ? "Replace STEP" : "Import STEP";
		detach.hidden = !mesh;
		status.textContent = mesh ? "STEP attached. Checks use its bounding box and the holes you enter." : "";
		enabled.setCustomValidity(upload ? "Wait for the STEP file to load." : "");
		validate();
	}
	detach.onclick = () => {
		mesh = undefined;
		error.textContent = "";
		update();
		sizes.width.focus();
	};
	input.onchange = async () => {
		const file = input.files?.[0];
		input.value = "";
		if (!file) return;
		if (!/\.(step|stp)$/i.test(file.name) || file.size > 16 * 1024 * 1024) {
			error.textContent = "Choose a .step or .stp file up to 16 MB.";
			return;
		}
		error.textContent = "";
		const form = new FormData();
		form.set("file", file);
		upload = new AbortController();
		update();
		try {
			const model = await post<Imported>("projects/reference", form, upload.signal);
			mesh = model.mesh;
			for (const field of ["width", "depth", "height"] as const) sizes[field].valueAsNumber = model[field];
		} catch (reason) {
			if (!upload.signal.aborted) error.textContent = (reason as Error).message;
		} finally {
			upload = undefined;
			update();
		}
	};
	enabled.addEventListener("change", () => { if (!enabled.checked) upload?.abort(); });
	enabled.closest("dialog")?.addEventListener("close", () => upload?.abort(), { once: true });
	update();
	return () => mesh ? { mesh } : {};
}

/** Load one display mesh per distinct STEP import. The printable STL stays separate. */
export async function loadReferences(parts: Reference[], signal: AbortSignal) {
	const files = new Map<string, Uint8Array>();
	const ids = new Set(parts.flatMap(part => part.mesh ? [part.mesh] : []));
	await Promise.all(Array.from(ids, async id => {
		try {
			const response = await fetch("/api/projects/reference/" + id + ".stl", { signal });
			if (!response.ok) return;
			const data = await response.arrayBuffer();
			if (data.byteLength > 84 && data.byteLength === 84 + 50 * new DataView(data).getUint32(80, true)) files.set(id, new Uint8Array(data));
		} catch {
			// A missing file still has a useful bounding box. The viewer identifies these parts.
		}
	}));
	return files;
}

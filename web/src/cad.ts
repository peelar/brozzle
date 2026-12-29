// Opens designs and changes their parameters, wherever a CAD program is at hand: on the studio's machine, or in a
// worker of this page when there is no studio. Both build the same design into the same mesh.
import type { Design, Paint, Parameter, PlateArea, RebuildRequest, Rebuilt } from "../../src/api.ts";
import { BED_FILE, PLATES_FILE, readPlates } from "../../src/plates.ts";
import type { Setup } from "./studio.ts";
import { type DesignSource, MAX_UPLOAD, portable, withImports } from "../../src/portable.ts";

export type Model = { source: DesignSource; stl: Uint8Array<ArrayBuffer>; parameters: Parameter[]; problems: string[]; paint?: Paint[] };
export type ModelFile = { name: string; data: Uint8Array<ArrayBuffer> };
export type Cad = {
	/** Opens a design, or STEP, STL and 3MF as a design with one import. */
	open(file: ModelFile): Promise<Model>;
	rebuild(source: DesignSource, parameters: Record<string, string>): Promise<Model>;
};

export const MODEL_FILES = [".sc", ".json", ".step", ".stp", ".stl", ".3mf"];

/** On the studio's machine. Quick, and nothing to download. */
export const studioCad: Cad = {
	open: async ({ name, data }) => ask({ file: { name, base64: await base64(data) }, parameters: {} }),
	rebuild: (source, parameters) => ask({ source, parameters }),
};

async function ask(request: RebuildRequest): Promise<Model> {
	const response = await fetch("/api/cad", { method: "POST", body: JSON.stringify(request), headers: { "Content-Type": "application/json" } }).catch(() => {
		throw new Error("The studio can't be reached. Check the connection and try again.");
	});
	const answer = (await response.json().catch(() => ({}))) as Rebuilt & { error?: string };
	if (!response.ok) throw new Error(answer.error ?? `The studio answered with an error (${response.status}).`);
	return { ...answer, source: portable(answer.source), stl: fromBase64(answer.stl) };
}

/** A large model took a tenth of a second to decode letter by letter. Browsers from 2025 on decode it at once. */
const fromBase64 = (text: string): Uint8Array<ArrayBuffer> =>
	typeof Uint8Array.fromBase64 === "function" ? Uint8Array.fromBase64(text) : Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));

export const base64 = (data: Uint8Array<ArrayBuffer>) =>
	new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve((reader.result as string).split(",")[1] ?? "");
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(new Blob([data]));
	});

export type WorkerRequest = { id: number; file: ModelFile } | { id: number; source: string; parameters: Record<string, string> };
export type WorkerAnswer = { id: number } & ({ model: Omit<Model, "source"> & { source: string } } | { error: string; crashed: boolean });

/** In this page, from /engines/cad. */
export function browserCad(): Cad {
	let worker: Worker | undefined;
	let last = 0;
	const waiting = new Map<number, { resolve: (model: Model) => void; reject: (error: Error) => void }>();
	const stop = (message: string) => {
		worker?.terminate();
		worker = undefined;
		for (const { reject } of waiting.values()) reject(new Error(message));
		waiting.clear();
	};
	const send = (request: Omit<WorkerRequest, "id">) =>
		new Promise<Model>((resolve, reject) => {
			if (!worker) {
				worker = new Worker(new URL("./cad-worker.ts", import.meta.url), { type: "module" });
				worker.onerror = () => stop("The CAD engine didn't start. Reload the page.");
				worker.onmessage = ({ data }: MessageEvent<WorkerAnswer>) => {
					const asked = waiting.get(data.id);
					waiting.delete(data.id);
					if ("model" in data) asked?.resolve({ ...data.model, source: portable(JSON.parse(data.model.source)) });
					else {
						asked?.reject(new Error(data.error));
						// After a crash its memory is in an unknown state. The next request starts a new one.
						if (data.crashed) stop(data.error);
					}
				};
			}
			const id = ++last;
			waiting.set(id, { resolve, reject });
			worker.postMessage({ id, ...request });
		});
	return {
		open: (file) => send({ file } as Omit<WorkerRequest, "id">),
		rebuild: (source, parameters) => send({ source: JSON.stringify(source), parameters } as Omit<WorkerRequest, "id">),
	};
}

let ownCad: Cad | undefined;
export const cadFor = ({ connected, engines }: Setup): Cad | undefined => (connected ? studioCad : engines.cad ? (ownCad ??= browserCad()) : undefined);

export async function versionFile(design: Design, version: number): Promise<ModelFile> {
	const { source } = design.versions.find(({ number }) => number === version)!;
	const response = await fetch(source);
	if (!response.ok) throw new Error("Couldn’t load this design. Check the connection and try again.");
	return { name: source.split("/").pop()!.includes(".") ? source : "model.json", data: new Uint8Array(await response.arrayBuffer()) };
}
export const readVersion = async (design: Design, version: number) => readSource(await versionFile(design, version));

/** The plates of a 3MF that has several, for `Origin`. */
export async function platesOf({ name, data }: ModelFile): Promise<PlateArea[]> {
	if (!/\.3mf$/i.test(name)) return [];
	try {
		const [settings, project] = await Promise.all([PLATES_FILE, BED_FILE].map((path) => unzip(data, path)));
		const text = (file?: Uint8Array) => file && new TextDecoder().decode(file);
		return readPlates(text(settings), text(project));
	} catch {
		// The CAD program says what is wrong with a damaged file.
		return [];
	}
}

/** The design in a file. SolidCraft's own files are ZIP archives with the JSON in them. Nothing for exchange formats. */
export async function readSource({ name, data }: ModelFile): Promise<unknown> {
	if (/\.json$/i.test(name) || data[0] === 0x7b) return JSON.parse(new TextDecoder().decode(data));
	if (!/\.sc$/i.test(name)) return undefined;
	const read = async (path: string) => {
		const file = await unzip(data, path);
		if (!file) throw new Error("This file holds no design.");
		return file;
	};
	return withImports(JSON.parse(new TextDecoder().decode(await read("document.json"))), read);
}

/** One file of a ZIP archive. */
async function unzip(data: Uint8Array<ArrayBuffer>, path: string): Promise<Uint8Array | undefined> {
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	let end = data.length - 22;
	while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
	if (end < 0) throw new Error("This file is damaged.");
	let at = view.getUint32(end + 16, true);
	for (let left = view.getUint16(end + 10, true); left > 0; left--) {
		const [method, packed, size, nameLength, extra, comment, local] = [
			view.getUint16(at + 10, true),
			view.getUint32(at + 20, true),
			view.getUint32(at + 24, true),
			view.getUint16(at + 28, true),
			view.getUint16(at + 30, true),
			view.getUint16(at + 32, true),
			view.getUint32(at + 42, true),
		];
		if (new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLength)) === path) {
			if (size > MAX_UPLOAD) throw new Error("This design is larger than 64 MB.");
			const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
			const body = new Blob([data.subarray(start, start + packed)]).stream();
			return new Uint8Array(await new Response(method === 0 ? body : body.pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
		}
		at += 46 + nameLength + extra + comment;
	}
	return undefined;
}

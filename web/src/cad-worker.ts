// SolidCraft's geometry engine without its window, built from cad/. It stays apart from this bundle and is loaded when
// a design is opened without a studio.
import type { Parameter } from "../../src/api.ts";
import { paintIn } from "../../src/colors.ts";
import type { WorkerAnswer, WorkerRequest } from "./cad.ts";

declare class Design {
	constructor(file: Uint8Array, name: string);
	change(parameters: string): void;
	parameters(): string;
	problems(): string;
	source(): Uint8Array<ArrayBuffer>;
	stl(): Uint8Array<ArrayBuffer>;
	bodies(): string;
	height(expression: string): number | undefined;
	free(): void;
}
type Engine = { default: (options: { module_or_path: string }) => Promise<unknown>; Design: typeof Design };
type Row = { name: string; expression: string; value: number | null; unit: string; comment: string; source: string; error: string | null };

let loading: Promise<Engine> | undefined;
const load = () =>
	(loading ??= (async () => {
		const folder = new URL("/engines/cad/", location.origin).href;
		const engine = (await import(/* @vite-ignore */ `${folder}brozzle_cad.js`)) as Engine;
		await engine.default({ module_or_path: `${folder}brozzle_cad_bg.wasm` });
		return engine;
	})());

/** The design it answered with last, still open, since most requests change that one further. */
let open: { source: string; design: Design } | undefined;

function answer(design: Design) {
	const source = new TextDecoder().decode(design.source());
	const rows = JSON.parse(design.parameters()) as Row[];
	open = { source, design };
	const stl = design.stl();
	const paint = paintIn(JSON.parse(source), stl, JSON.parse(design.bodies()) as [string, number][], (expression) => design.height(expression));
	return {
		source,
		stl,
		...(paint && { paint }),
		problems: JSON.parse(design.problems()) as string[],
		parameters: rows.flatMap(({ name, expression, value, unit, comment, error, source }): Parameter[] =>
			source === "user" ? [{ name, expression, value, unit, comment, ...(error ? { error } : {}) }] : [],
		),
	};
}

self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
	const post = (message: WorkerAnswer, transfer: Transferable[] = []) => self.postMessage(message, { transfer });
	try {
		const { Design } = await load();
		let design: Design;
		if ("file" in data) design = new Design(data.file.data, data.file.name);
		else {
			design = open && JSON.stringify(JSON.parse(open.source)) === data.source ? open.design : new Design(new TextEncoder().encode(data.source), "design.json");
			if (Object.keys(data.parameters).length) design.change(JSON.stringify(data.parameters));
		}
		if (open && open.design !== design) open.design.free();
		const model = answer(design);
		post({ id: data.id, model }, [model.stl.buffer]);
	} catch (error) {
		post({ id: data.id, error: (error as Error).message, crashed: error instanceof WebAssembly.RuntimeError });
	}
};

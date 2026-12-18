import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import { defineTool } from "@earendil-works/pi-durable";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Design, DesignTargets, DesignVersion, FitTest, RebuildRequest, Rebuilt, SavedVersion, SaveRequest, Verification } from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import { hasPrinter, keepFile } from "./backend.ts";
import { command, inspect, measurePrintable, openCad, run } from "./cad.ts";
import { fitParameter } from "./fit-geometry.ts";
import { addFile } from "./library.ts";
import { text } from "./mcp.ts";
import { cleanText, designKind, portable, Refused } from "./portable.ts";
import { hasOwnPrinters } from "./printers.ts";
import { verify } from "./verification.ts";

// designs/<id>/design.json and designs/<id>/v<number>/{version.json, model.sc, model.stl, <view>.png}
export const DESIGNS = resolve(DATA_DIR, "designs");
const VIEWS = ["iso", "front", "right", "top", "back", "bottom"];

const changed = new Set<() => void>();
export function onDesignsChanged(listener: () => void): () => void {
	changed.add(listener);
	return () => changed.delete(listener);
}

export async function readJson<T>(path: string): Promise<T> {
	return JSON.parse(await readFile(path, "utf8")) as T;
}

type DesignFile = Pick<Design, "name" | "kind">;
type VersionFile = Pick<DesignVersion, "number" | "note" | "author" | "credit" | "createdAt" | "size" | "libraryFileId" | "verification" | "parameters"> & {
	/** The browser's save it came from, so that a retry isn't a second version. */
	request?: string;
	/** Written atomically with the geometry, so a retry can recover a committed fit result. */
	fit?: { id: string; result: NonNullable<FitTest["result"]> };
};

export async function versionNumbers(id: string): Promise<number[]> {
	const names = await readdir(join(DESIGNS, id)).catch(() => []);
	return names.flatMap((name) => (/^v\d+$/.test(name) ? [Number(name.slice(1))] : [])).sort((a, b) => b - a);
}

const isId = (id: string) => /^[a-z0-9][a-z0-9-]*$/.test(id);
const folderOf = (id: string, version: number) => join(DESIGNS, id, `v${version}`);
export const versionFile = (id: string, version: number) => readJson<VersionFile>(join(folderOf(id, version), "version.json"));

export async function listDesigns(): Promise<Design[]> {
	const designs: Design[] = [];
	for (const id of (await readdir(DESIGNS).catch(() => [])).filter(isId)) {
		const versions = await Promise.all(
			(await versionNumbers(id)).map(async (number) => {
				const url = `api/designs/${id}/v${number}`;
				const { request: _request, fit: _fit, ...version } = await versionFile(id, number);
				// Kept for when Bambuddy is used again. The studio's own library doesn't know it.
				if (hasOwnPrinters()) version.libraryFileId = null;
				return { ...version, pictures: VIEWS.map((view) => `${url}/${view}.png`), stl: `${url}/model.stl`, source: `${url}/model.sc` };
			}),
		);
		if (versions.length) {
			const { name, kind } = await readJson<DesignFile>(join(DESIGNS, id, "design.json"));
			designs.push({ id, name, kind: designKind(kind), versions });
		}
	}
	return designs.sort((a, b) => b.versions[0]!.createdAt.localeCompare(a.versions[0]!.createdAt));
}

/** The design a library file or print came from, by the name `writeVersion` gave it. */
export function designOf(filename: string | null | undefined, designs: Design[]): { id: string; version: number } | null {
	// A fit strip must never show the picture of the entire part at approval.
	if (/-fit-[a-f0-9]{8}\.gcode\.3mf$/i.test(filename ?? "")) return null;
	const [, id, version] = /^(.+)-v(\d+)(?:[._ ]|$)/.exec(filename ?? "") ?? [];
	return designs.some((design) => design.id === id) ? { id: id!, version: Number(version) } : null;
}

/** An attachment can have the name of a saved STL. Only credit that version if the geometry file matches. */
export async function savedSource(filename: string, data: Buffer): Promise<SavedVersion | undefined> {
	const [, design, number] = /^(.+)-v([1-9]\d*)\.stl$/.exec(filename) ?? [];
	if (!design || !isId(design)) return;
	const version = Number(number);
	try {
		if (data.equals(await readFile(join(folderOf(design, version), "model.stl")))) return { design, version };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

export const listDesignsTool = defineTool({
	name: "list_designs",
	description:
		"List the saved designs with their versions, newest first. Includes editable lengths in mm and the latest geometry checks. The user saves versions too.",
	parameters: obj({}),
	replay: "safe",
	execute: async () =>
		text(
			(await listDesigns()).map(({ id, name, kind, versions }) => ({
				design_id: id,
				name,
				kind,
				versions: versions.map(({ number, note, size, libraryFileId, parameters, verification }, index) => ({
					number,
					note,
					size_mm: size,
					library_file_id: libraryFileId,
					parameters_mm: parameters,
					...(index === 0 ? { verification } : {}),
				})),
			})),
		),
});

const slug = (name: string) =>
	name
		.normalize("NFKD")
		.toLowerCase()
		.replace(/\p{M}/gu, "")
		.replaceAll("ł", "l")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 60);

/** Does one piece of work after the other. */
export function createQueue() {
	let last: Promise<unknown> = Promise.resolve();
	return <T>(work: () => Promise<T>): Promise<T> => {
		const next = last.then(work);
		last = next.catch(() => undefined);
		return next;
	};
}
/** Versions are written one at a time, so that designers and the browser can't take the same number. */
export const oneAtATime = createQueue();

type NewVersion = DesignFile & Pick<VersionFile, "note" | "author" | "credit" | "request" | "fit"> & { design: string | null; targets?: DesignTargets };
export type Written = SavedVersion & { size: DesignVersion["size"]; libraryFileId: number | null; verification: Verification };

/** Saves the design this CAD program has open as the next version. Call it inside `oneAtATime`. */
export async function writeVersion(client: Client, { design, name, kind, note, author, credit, request, fit, targets }: NewVersion): Promise<Written> {
	const extents = await measurePrintable(client);
	const size = extents.map((mm) => Number(mm.toFixed(1))) as DesignVersion["size"];
	const { parameters: rows, bodies } = await inspect(client);
	const parameters = rows.flatMap(fitParameter);
	if (design !== null && !(isId(design) && (await versionNumbers(design)).length)) throw new Refused(`There is no design ${design}`);
	const taken = new Set(await readdir(DESIGNS));
	const base = slug(name) || "design";
	let id = design ?? base;
	for (let n = 2; design === null && taken.has(id); n++) id = `${base}-${n}`;
	const number = ((await versionNumbers(id))[0] ?? 0) + 1;
	if (number > 1) {
		const before = await versionFile(id, number - 1);
		if (targets === undefined) targets = before.verification?.targets;
		// A change to someone else's model is still theirs.
		credit ??= before.credit;
	}

	// Written aside first, so that a crash leaves no half version.
	let verification: Verification;
	const folder = join(DESIGNS, `.${randomUUID()}`);
	await mkdir(folder);
	try {
		await run(client, "save", { path: join(folder, "model.sc") });
		await run(client, "export", { path: join(folder, "model.stl") });
		for (const view of VIEWS) {
			await run(client, "screenshot", { view, source: "model", grid: false, width: 1200, height: 900, path: join(folder, `${view}.png`) });
		}
		verification = await verify(client, bodies, extents, targets);
		const version: VersionFile = {
			number,
			note,
			author,
			...(credit && { credit }),
			createdAt: new Date().toISOString(),
			size,
			libraryFileId: null,
			verification,
			parameters,
			request,
			fit,
		};
		await writeFile(join(folder, "version.json"), JSON.stringify(version));
		await mkdir(join(DESIGNS, id), { recursive: true });
		await writeFile(join(DESIGNS, id, "design.json"), JSON.stringify({ name, kind } satisfies DesignFile));
		await rename(folder, folderOf(id, number));
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
	// The version is safe by now. Bambuddy may be down.
	const libraryFileId = await libraryFile(id, number).catch((error) => (console.error("The STL is not in the library yet:", error), null));
	for (const listener of changed) listener();
	return { design: id, version: number, size, libraryFileId, verification };
}

/**
 * Removes every version of a design. Its empty folder stays, so a new design never takes the id
 * that old share links, fit tests and print cards name. Prints keep their own sliced files.
 */
export function deleteDesign(id: unknown): Promise<void> {
	if (typeof id !== "string" || !isId(id)) throw new Refused("Choose a design to delete.");
	return oneAtATime(async () => {
		if (!(await versionNumbers(id)).length) return;
		const trash = join(DESIGNS, `.${randomUUID()}`);
		await rename(join(DESIGNS, id), trash);
		await mkdir(join(DESIGNS, id));
		await rm(trash, { recursive: true, force: true });
		for (const listener of changed) listener();
	});
}

export async function libraryFile(id: string, number: number): Promise<number | null> {
	const stl = () => readFile(join(folderOf(id, number), "model.stl"));
	if (hasOwnPrinters()) return addFile(`${id}-v${number}.stl`, await stl()).id;
	const version = await versionFile(id, number);
	if (version.libraryFileId !== null || !hasPrinter()) return version.libraryFileId;
	const folder = folderOf(id, number);
	const libraryFileId = await keepFile(new File([await stl()], `${id}-v${number}.stl`));
	const draft = join(folder, "version.json.tmp");
	await writeFile(draft, JSON.stringify({ ...version, libraryFileId } satisfies VersionFile));
	await rename(draft, join(folder, "version.json"));
	for (const listener of changed) listener();
	return libraryFileId;
}

export const designFile = defineTool({
	name: "design_file",
	description: "Get the library file id of a saved design's STL, for slice_model. Puts it into the library if it isn't there yet.",
	parameters: obj({ design_id: str(), version: opt(int({ description: "Default: the newest" })) }),
	execute: async ({ design_id: id, version }) => {
		const found = (await listDesigns()).find((design) => design.id === id)?.versions.find(({ number }) => version === undefined || number === version);
		if (!found) throw new Error("There is no such design or version. list_designs names them.");
		return text({
			design_id: id,
			version: found.number,
			note: found.note,
			size_mm: found.size,
			verification: found.verification,
			library_file_id: await libraryFile(id, found.number),
		});
	},
});

/** Runs the CAD program for one job, apart from the designs that are open. */
export async function withCad<T>(work: (client: Client, folder: string) => Promise<T>): Promise<T> {
	await mkdir(DESIGNS, { recursive: true });
	const folder = join(DESIGNS, `.${randomUUID()}`);
	await mkdir(folder);
	let client: Client | undefined;
	try {
		client = await openCad([DESIGNS]);
		return await work(client, folder);
	} finally {
		await client?.close();
		await rm(folder, { recursive: true, force: true });
	}
}

export class Stale extends Error {}

/** Keeps a version made in the browser. The shape is built again here, so the STL and pictures always fit the source. */
export function saveFromBrowser(save: SaveRequest): Promise<SavedVersion> {
	const name = cleanText(save.name, 80);
	const note = cleanText(save.note, 200);
	if (!name) throw new Refused("Give the design a name");
	if (!/^[\w-]{8,64}$/.test(save.request)) throw new Refused("The save has no id");
	const source = portable(save.source);
	return oneAtATime(async () => {
		for (const { id, versions } of await listDesigns()) {
			for (const { number } of versions) if ((await versionFile(id, number)).request === save.request) return { design: id, version: number };
		}
		const newest = save.design === null ? undefined : (await versionNumbers(save.design))[0];
		if (newest !== undefined && newest !== save.base && !save.anyway) throw new Stale(`v${newest} was saved since you opened v${save.base}.`);
		return withCad(async (client, folder) => {
			await openSource(client, folder, source);
			const { design, version } = await writeVersion(client, {
				design: save.design,
				name,
				kind: designKind(save.kind),
				note,
				request: save.request,
			});
			return { design, version };
		});
	});
}

export async function openSource(client: Client, folder: string, source: object): Promise<void> {
	const path = join(folder, "design.json");
	await writeFile(path, JSON.stringify(source));
	await run(client, "open", { path });
}

/** A CAD program with the design it answered last still open, since the next change most often builds on that one. */
type Bench = { client: Client; folder: string; source: string };
let idle: Bench | undefined;
let idleTimer: NodeJS.Timeout | undefined;
/** Starting the program and opening the design took about 50 ms of every change. */
const IDLE_MS = 5 * 60_000;

async function closeBench({ client, folder }: Bench) {
	await client.close().catch(() => {});
	await rm(folder, { recursive: true, force: true });
}

function keepBench(bench: Bench) {
	if (idle) void closeBench(idle);
	idle = bench;
	clearTimeout(idleTimer);
	idleTimer = setTimeout(() => {
		if (idle === bench) idle = undefined;
		void closeBench(bench);
	}, IDLE_MS).unref();
}

export async function rebuild({ source, file, parameters }: RebuildRequest): Promise<Rebuilt> {
	const wanted = source && JSON.stringify(portable(source));
	// Another request at the same time opens a program of its own.
	let bench = !file && idle?.source === wanted ? idle : undefined;
	if (bench) idle = undefined;
	else {
		await mkdir(DESIGNS, { recursive: true });
		const folder = join(DESIGNS, `.${randomUUID()}`);
		await mkdir(folder);
		let client: Client | undefined;
		try {
			client = await openCad([DESIGNS], () => {
				if (idle?.client === client) idle = undefined;
			});
			if (file) {
				const [extension] = /\.(?:sc|json|stl|step|stp|3mf)$/i.exec(file.name) ?? [];
				if (!extension) throw new Refused("Open a SolidCraft, STEP, STL or 3MF file");
				const path = join(folder, `${slug(file.name.slice(0, -extension.length)) || "model"}${extension.toLowerCase()}`);
				await writeFile(path, Buffer.from(file.base64, "base64"));
				await run(client, "open", { path });
			} else {
				await openSource(client, folder, portable(source));
			}
		} catch (error) {
			await client?.close();
			await rm(folder, { recursive: true, force: true });
			throw error;
		}
		bench = { client, folder, source: "" };
	}
	const { client, folder } = bench;
	try {
		if (Object.keys(parameters).length) await command(client, "parameters.change", { changes: parameters });
		const { parameters: rows, problems } = await inspect(client);
		const [json, stl] = [join(folder, "out.json"), join(folder, "out.stl")];
		await run(client, "export", { path: json });
		await run(client, "export", { path: stl });
		const result = { source: portable(await readJson(json)), stl: (await readFile(stl)).toString("base64"), parameters: rows, problems };
		keepBench({ client, folder, source: JSON.stringify(result.source) });
		return result;
	} catch (error) {
		// A change it refused may have left the design half changed.
		await closeBench(bench);
		throw error;
	}
}

/** A model as the STL the slicer takes. Other formats, and STL files as text, go through the CAD program. */
export async function toStl(model: Buffer, path: string): Promise<Buffer> {
	const isBinaryStl = path.endsWith(".stl") && model.length >= 84 && model.length === 84 + model.readUInt32LE(80) * 50;
	if (isBinaryStl) return model;
	return withCad(async (client, folder) => {
		const [source, stl] = [join(folder, `model${extname(path)}`), join(folder, "out.stl")];
		await writeFile(source, model);
		await run(client, "open", { path: source });
		await run(client, "export", { path: stl });
		return readFile(stl);
	});
}

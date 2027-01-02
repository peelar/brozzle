import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import { defineTool } from "@earendil-works/pi-durable";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type {
	Design,
	DesignBody,
	DesignRef,
	DesignTargets,
	DesignVersion,
	FitTest,
	Paint,
	Plate,
	PlateArea,
	RebuildRequest,
	Rebuilt,
	SavedVersion,
	SaveRequest,
	Verification,
} from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import { analysis, command, inspect, measureBodies, measurePrintable, openCad, run } from "./cad.ts";
import { describeColors, hasBands, painted, paintOf, shownColors, storedBands } from "./colors.ts";
import { fileNameOf } from "./design-name.ts";
import { fitParameter } from "./fit-geometry.ts";
import { backFrom, currentOf, forwardFrom, goneTo } from "./history.ts";
import { addFile } from "./library.ts";
import { text } from "./mcp.ts";
import { BED_FILE, checkPlates, movesTogether, PLATES_FILE, readPlates, splitPlates, together } from "./plates.ts";
import { cleanText, designKind, portable, Refused } from "./portable.ts";
import { hasOwnPrinters } from "./printers.ts";
import { stlCorners } from "./project.ts";
import { checkMechanics, snapCoverage } from "./mechanics.ts";
import { checkTrial } from "./trial.ts";
import { checkMotion } from "./motion.ts";
import { printability } from "./printability.ts";
import { lengthsOf, matchChecks, refreshMatches } from "./requirements.ts";
import { verify } from "./verification.ts";
import { unzip, zipEntries } from "./zip.ts";

// designs/<id>/design.json and designs/<id>/v<number>/{version.json, model.sc, model.stl, <view>.png}, with
// plate-<number>.{stl,png} for each of several plates
export const DESIGNS = resolve(DATA_DIR, "designs");
const VIEWS = ["iso", "front", "right", "top", "back", "bottom"];

const changed = new Set<() => void>();
export function onDesignsChanged(listener: () => void): () => void {
	changed.add(listener);
	return () => changed.delete(listener);
}

const saved = new Set<(design: string, version: number) => void>();
/** Hears of every new version once it is safe on the disk. The listener runs inside `oneAtATime`, so it must not wait for it. */
export function onVersionSaved(listener: (design: string, version: number) => void): () => void {
	saved.add(listener);
	return () => saved.delete(listener);
}

export async function readJson<T>(path: string): Promise<T> {
	return JSON.parse(await readFile(path, "utf8")) as T;
}

type DesignFile = Pick<Design, "name" | "kind" | "current" | "tip">;
type VersionFile = Pick<
	DesignVersion,
	"bodies" | "number" | "from" | "chat" | "note" | "author" | "credit" | "createdAt" | "size" | "libraryFileId" | "verification" | "parameters"
> & {
	/** The browser's save it came from, so that a retry isn't a second version. */
	request?: string;
	plates?: Omit<Plate, "picture" | "stl">[];
	/** Its pictures show the plates close together. `retakePictures` does the ones from before that. */
	isTogether?: true;
	/** Written atomically with the geometry, so a retry can recover a committed fit result. */
	fit?: { id: string; result: NonNullable<FitTest["result"]> };
};

export async function versionNumbers(id: string): Promise<number[]> {
	const names = await readdir(join(DESIGNS, id)).catch(() => []);
	return names.flatMap((name) => (/^v\d+$/.test(name) ? [Number(name.slice(1))] : [])).sort((a, b) => b - a);
}

export const isId = (id: string) => /^[a-z0-9][a-z0-9-]*$/.test(id);
const folderOf = (id: string, version: number) => join(DESIGNS, id, `v${version}`);
export const versionFile = (id: string, version: number) => readJson<VersionFile>(join(folderOf(id, version), "version.json"));
/** The id stands in for a design that was deleted. */
export const designName = (id: string) =>
	readJson<DesignFile>(join(DESIGNS, id, "design.json")).then(
		({ name }) => name,
		() => id,
	);

const designPath = (id: string) => join(DESIGNS, id, "design.json");
async function writeDesign(id: string, design: DesignFile) {
	const path = designPath(id);
	await writeFile(`${path}.tmp`, JSON.stringify(design));
	await rename(`${path}.tmp`, path);
}

/** What back and forward follow in a design. */
async function treeOf(id: string) {
	const versions = await Promise.all((await versionNumbers(id)).map((number) => versionFile(id, number)));
	return { ...(await readJson<DesignFile>(designPath(id))), versions };
}
/** The version a design is on. */
export const currentVersion = async (id: string) => currentOf(await treeOf(id));

export async function listDesigns(): Promise<Design[]> {
	const designs: Design[] = [];
	for (const id of (await readdir(DESIGNS).catch(() => [])).filter(isId)) {
		try {
			const versions = await Promise.all(
				(await versionNumbers(id)).map(async (number) => {
					const url = `api/designs/${id}/v${number}`;
					const { request: _request, fit: _fit, plates, isTogether, ...version } = await versionFile(id, number);
					// An id saved here before named a file in Bambuddy's library, which the studio no longer uses.
					version.libraryFileId = null;
					const paint = paintOf(version.bodies);
					return {
						...version,
						...(paint && { paint }),
						...(plates && {
							plates: plates.map((plate) => ({ ...plate, picture: `${url}/plate-${plate.number}.png`, stl: `${url}/plate-${plate.number}.stl` })),
						}),
						// Browsers keep a picture for good, so one that was taken again needs an address of its own.
						pictures: VIEWS.map((view) => `${url}/${view}.png${isTogether ? "?together" : ""}`),
						stl: `${url}/model.stl`,
						source: `${url}/model.sc`,
					};
				}),
			);
			if (versions.length) {
				const design = await readJson<DesignFile>(designPath(id));
				designs.push({ ...design, id, kind: designKind(design.kind), versions });
			}
		} catch (error) {
			// A delete can move the whole design after we read its version numbers.
			if ((error as NodeJS.ErrnoException).code !== "ENOENT" || (await versionNumbers(id)).length) throw error;
		}
	}
	refreshMatches(designs);
	return designs.sort((a, b) => b.versions[0]!.createdAt.localeCompare(a.versions[0]!.createdAt));
}

/** An attachment can have the name of a saved STL. Only credit that version if the geometry file matches. */
export async function savedSource(filename: string, data: Buffer): Promise<SavedVersion | undefined> {
	const [, design, number, plate] = /^(.+)-v([1-9]\d*)(?:-plate-([1-9]\d*))?\.stl$/.exec(filename) ?? [];
	if (!design || !isId(design)) return;
	const version = Number(number);
	try {
		if (data.equals(await readFile(join(folderOf(design, version), plate ? `plate-${plate}.stl` : "model.stl"))))
			return { design, version, ...(plate && { plate: Number(plate) }) };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

export const listDesignsTool = defineTool({
	name: "list_designs",
	description:
		"List the saved designs with their versions, newest first. current is the main version, the one the user is on, which may be older than the newest: go on from that one. Includes editable lengths in mm, the plates of a version that prints on several, and its geometry checks and colors. The user saves versions too.",
	parameters: obj({}),
	replay: "safe",
	execute: async () =>
		text(
			(await listDesigns()).map((design) => ({
				design_id: design.id,
				name: design.name,
				kind: design.kind,
				current: currentOf(design),
				versions: design.versions.map(({ number, from, note, size, plates, libraryFileId, parameters, verification, bodies, paint }) => ({
					number,
					...(from !== undefined && { from }),
					note,
					size_mm: size,
					...(plates && { plates: plates.map(({ number, name, size }) => ({ plate: number, name, size_mm: size })) }),
					library_file_id: libraryFileId,
					parameters_mm: parameters,
					...(paint && { colors: describeColors(bodies) }),
					...(number === currentOf(design) ? { verification } : {}),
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

/** An id for a new design that no other has or had. */
async function freeId(name: string) {
	const taken = new Set(await readdir(DESIGNS));
	const base = slug(name) || "design";
	let id = base;
	for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
	return id;
}

/** Does one piece of work after the other. */
export function createQueue() {
	let last: Promise<unknown> = Promise.resolve();
	return <T>(work: () => Promise<T>): Promise<T> => {
		const next = last.then(work);
		last = next.catch(() => undefined);
		return next;
	};
}
/** Versions are written one at a time, so that chats and the browser can't take the same number. */
export const oneAtATime = createQueue();

type NewVersion = Pick<DesignFile, "name" | "kind"> &
	Pick<VersionFile, "note" | "author" | "credit" | "request" | "fit" | "from"> & {
		design: string | null;
		targets?: DesignTargets;
		/** A rejected agent draft must never enter history or the print library. */
		review?: (report: Verification, stl: string) => Promise<void>;
		/** The chat it was made in. By default that of the version it was made from. */
		chat?: string;
		/** Keeps the design on the version it is on, with the new one ahead of it. */
		isAhead?: boolean;
		/** By default those of the version it was made from. */
		plates?: PlateArea[];
	};
export type Written = SavedVersion & { size: DesignVersion["size"]; library: InLibrary; verification: Verification; bodies: DesignBody[] | undefined };

/**
 * Saves the design this CAD program has open as a new version, made from version `from` or else the one the design is on.
 * The design is on the new one then. Call it inside `oneAtATime`.
 */
export async function writeVersion(client: Client, input: NewVersion): Promise<Written> {
	const candidate = await stageVersion(client, input);
	try {
		return await candidate.publish();
	} finally {
		await candidate.discard();
	}
}

/** Prepare and publish inside oneAtATime. A model can study these exact pictures between the two without blocking other saves. */
export async function stageVersion(
	client: Client,
	{ design, name, kind, note, author, credit, request, fit, targets, from, chat, isAhead, plates, review }: NewVersion,
) {
	const extents = await measurePrintable(client);
	const size = extents.map((mm) => Number(mm.toFixed(1))) as DesignVersion["size"];
	const { parameters: rows, bodies, problems, snapIds } = await inspect(client);
	if (review && problems.length) throw new Refused("Correct the failed CAD steps before saving: " + problems.join(". "));
	const parameters = rows.flatMap(fitParameter);
	if (design !== null && !(isId(design) && (await versionNumbers(design)).length)) throw new Refused(`There is no design ${design}`);
	const number = design === null ? 1 : ((await versionNumbers(design))[0] ?? 0) + 1;
	const linked = new Map<string, number | undefined>();
	const tree = design === null ? undefined : await treeOf(design);
	if (design && tree) {
		from ??= currentOf(tree);
		const before = await versionFile(design, from);
		chat ??= before.chat ?? undefined;
		if (targets === undefined) targets = before.verification?.targets;
		// A change to someone else's model is still theirs.
		credit ??= before.credit;
		plates ??= before.plates;
	}

	// Written aside first, so that a crash leaves no half version.
	const folder = join(DESIGNS, `.${randomUUID()}`);
	await mkdir(folder);
	const discard = () => rm(folder, { recursive: true, force: true });
	try {
		await run(client, "save", { path: join(folder, "model.sc") });
		await run(client, "export", { path: join(folder, "model.stl") });
		const stl = await readFile(join(folder, "model.stl"));
		const made = await bodiesIn(client, folder, stl).catch(() => undefined);
		const paint = paintOf(made);
		const verification = await verify(client, bodies, extents, targets);
		if (review && snapIds.length) verification.checks.push(...(await snapCoverage(client, snapIds, targets)));
		if (targets) {
			verification.checks.push(...lengthsOf(targets, parameters));
			if (targets.mechanics?.length) {
				verification.mechanicalParameters = rows.flatMap(({ name, value, error, unit }) =>
					unit === "mm" && !error && value !== null ? [{ name, value }] : [],
				);
				verification.checks.push(...checkMechanics(targets, verification.mechanicalParameters));
			}
			if (targets.matches?.length) {
				const sources = new Map<string, VersionFile>();
				for (const { design: source, version } of targets.matches) {
					if (source === design || !isId(source)) throw new Refused("Match a length of another saved design.");
					const key = source + "@" + (version ?? "main");
					if (sources.has(key)) continue;
					const saved = await versionNumbers(source);
					if (version === undefined ? saved.length : saved.includes(version)) {
						const actual = version ?? (await currentVersion(source));
						sources.set(key, await versionFile(source, actual));
						if (version === undefined || !linked.has(source)) linked.set(source, version === undefined ? actual : undefined);
					}
				}
				verification.checks.push(...matchChecks(targets, { parameters, bodies: made }, (source, v) => sources.get(source + "@" + (v ?? "main"))));
			}
			if (targets.spaces?.length || targets.motions?.length) verification.checks.push(...(await checkMotion(join(folder, "model.sc"), targets)));
		}
		if (!plates?.length) verification.checks.push(...printability(stl, targets?.nozzle ?? 0.4));
		await checkTrial(verification, stl, !!plates?.length);
		await review?.(verification, join(folder, "model.stl"));
		const printed = await writePlates(folder, plates ?? [], paint, targets?.nozzle);
		if (!printed.length && !(hasBands(paint) && (await paintPictures(folder, stl, paint!)))) await takePictures(client, folder);
		const version: VersionFile = {
			number,
			...(made && { bodies: made }),
			...(from !== undefined && { from }),
			chat: chat ?? null,
			note,
			author,
			...(credit && { credit }),
			createdAt: new Date().toISOString(),
			size,
			...(printed.length && { plates: printed, isTogether: true as const }),
			libraryFileId: null,
			verification,
			parameters,
			request,
			fit,
		};
		const publish = async (): Promise<Written> => {
			const id = design ?? (await freeId(name));
			if (tree && ((await versionNumbers(id))[0] !== number - 1 || (await currentVersion(id)) !== currentOf(tree)))
				throw new Refused("The design changed during review. Open the latest version and apply your changes there.");
			for (const [source, expected] of linked)
				if (!(await versionNumbers(source)).length || (expected !== undefined && (await currentVersion(source)) !== expected))
					throw new Refused("A linked design changed during review. Check its dimensions and save again.");
			await writeFile(join(folder, "version.json"), JSON.stringify(version));
			await mkdir(join(DESIGNS, id), { recursive: true });
			// A version it names that isn't there yet counts as the newest one.
			await writeDesign(id, { name, kind, current: isAhead && tree ? currentOf(tree) : number, tip: number });
			await rename(folder, folderOf(id, number));

			// The version is safe by now.
			const library = await libraryFiles(id, number).catch(
				(error): InLibrary => (console.error("The STL is not in the library yet:", error), { library_file_id: null }),
			);
			for (const listener of changed) listener();
			for (const listener of saved) listener(id, number);
			return { design: id, version: number, size, library, verification, bodies: made };
		};
		return { publish, discard, folder, views: VIEWS, verification, size };
	} catch (error) {
		await discard();
		throw error;
	}
}

/** Puts a design on a version, or on the one before or after it. Call it inside `oneAtATime`. */
export async function moveDesign(id: string, to: number | "back" | "forward"): Promise<SavedVersion> {
	if (!isId(id) || !(await versionNumbers(id)).length) throw new Refused("This design is gone.");
	const { versions, ...design } = await treeOf(id);
	const tree = { ...design, versions };
	const number = to === "back" ? backFrom(tree) : to === "forward" ? forwardFrom(tree) : to;
	if (number === undefined) throw new Refused(to === "back" ? "This is the first version." : "This is the last version.");
	if (!versions.some((version) => version.number === number)) throw new Refused("There is no such version.");
	await writeDesign(id, { ...design, ...goneTo(tree, number) });
	for (const listener of changed) listener();
	return { design: id, version: number };
}

/**
 * Writes down the chat of each version saved before versions kept it. `chatOf` finds it from what the chats say.
 * A version made by hand belongs to the chat of the one before it.
 */
export async function findChats(chatsOf: () => Promise<ReadonlyMap<string, string>>): Promise<void> {
	const lacking = (await listDesigns()).filter(({ versions }) => versions.some(({ chat }) => chat === undefined));
	if (!lacking.length) return;
	const chats = await chatsOf();
	await oneAtATime(async () => {
		for (const { id } of lacking) {
			let before: string | null = null;
			for (const number of (await versionNumbers(id)).reverse()) {
				const version = await versionFile(id, number);
				if (version.chat === undefined) {
					version.chat = chats.get(`${id}/${number}`) ?? before;
					const path = join(folderOf(id, number), "version.json");
					await writeFile(`${path}.tmp`, JSON.stringify(version));
					await rename(`${path}.tmp`, path);
				}
				before = version.chat;
			}
		}
	});
	for (const listener of changed) listener();
}

/** The colors of the open design. `shown` gives those of a body. */
export async function colorsOf(client: Client) {
	const { bodies: looks } = await analysis<{ bodies: Record<string, { color?: string }> }>(client, "appearance.list", {});
	const { metadata } = await analysis<{ metadata: object }>(client, "document.metadata", {});
	const bands = storedBands(metadata);
	const heights = new Map<string, number>();
	for (const expression of new Set(bands.flatMap(({ from, to }) => [from, to]))) {
		const height = expression !== undefined && (await heightOf(client, expression));
		if (typeof height === "number") heights.set(expression!, height);
	}
	const own = (body: string) => (/^#[\da-f]{6}$/i.test(looks[body]?.color ?? "") ? looks[body]!.color : undefined);
	return {
		isColored: bands.length > 0 || Object.keys(looks).some(own),
		own,
		shown: (body: string, range: readonly [number, number]) => shownColors({ body, color: own(body), range }, bands, (expression) => heights.get(expression)),
	};
}
/** An expression with the design's dimensions in mm, or nothing when it is wrong. */
export async function heightOf(client: Client, expression: string): Promise<number | undefined> {
	const { ok, value } = await analysis<{ ok: boolean; value?: number }>(client, "expr.evaluate", { expression, kind: "length" });
	return ok ? value : undefined;
}

/**
 * The bodies of the open design, and where each is in the `stl` CAD made of it. CAD writes one after the other, which is
 * checked here: none when it ever doesn't.
 */
export async function bodiesIn(client: Client, folder: string, stl: Buffer): Promise<DesignBody[]> {
	const path = join(folder, `${randomUUID()}.stl`);
	const found: DesignBody[] = [];
	let at = 84;
	try {
		const colors = await colorsOf(client);
		for (const { name, bbox, volume_mm3, area_mm2, center_of_mass } of await measureBodies(client)) {
			await command(client, "file.export", { path, bodies: [name] });
			const mesh = (await readFile(path)).subarray(84);
			if (!mesh.equals(stl.subarray(at, at + mesh.length))) return [];
			at += mesh.length;
			const round = (value: number) => Number(value.toFixed(4));
			found.push({
				name,
				triangles: mesh.length / 50,
				mesh: createHash("sha256").update(mesh).digest("hex").slice(0, 12),
				measures: [volume_mm3, area_mm2, ...center_of_mass.map((value, axis) => value - bbox.min[axis]!)].map(round),
				at: bbox.min.map(round) as DesignBody["at"],
				...colors.shown(name, [bbox.min[2]!, bbox.max[2]!]),
			});
		}
		return at === stl.length ? found : [];
	} finally {
		await rm(path, { force: true });
	}
}

/** `axes` stand at the origin, which is in the middle of plates that were brought together. */
async function takePictures(client: Client, folder: string, axes = true) {
	for (const view of VIEWS)
		await run(client, "screenshot", { view, source: "model", grid: false, axes, width: 1200, height: 900, path: join(folder, `${view}.png`) });
}

/** Opens a mesh in its colors, to take pictures of. SolidCraft has no colors by height, so all of one color is a body here. */
export async function openPainted(client: Client, folder: string, stl: Uint8Array, paint: readonly Paint[]): Promise<void> {
	const { corners, colors } = painted(stlCorners(stl), paint, "");
	await run(client, "new_design", { name: "Colors" });
	for (const [color, triangles] of Map.groupBy(colors.keys(), (i) => colors[i]!)) {
		const mesh = Buffer.alloc(84 + triangles.length * 50);
		mesh.writeUInt32LE(triangles.length, 80);
		for (const [n, triangle] of triangles.entries()) for (let k = 0; k < 9; k++) mesh.writeFloatLE(corners[triangle * 9 + k]!, 84 + n * 50 + 12 + k * 4);
		const path = join(folder, `${randomUUID()}.stl`);
		await writeFile(path, mesh);
		const { created_bodies: bodies } = await analysis<{ created_bodies: string[] }>(client, "file.insert_mesh", { path });
		await rm(path);
		if (color) await command(client, "appearance.assign", { bodies, color });
	}
}

/** Takes the pictures of a version with colors by height, and says whether it could. */
async function paintPictures(folder: string, stl: Uint8Array, paint: readonly Paint[], axes = true): Promise<boolean> {
	try {
		await withCad(async (client, scratch) => {
			await openPainted(client, scratch, stl, paint);
			await takePictures(client, folder, axes);
		});
		return true;
	} catch (error) {
		console.error("The pictures have no colors by height:", (error as Error).message);
		return false;
	}
}

/** Moves the bodies of the open design so that its plates lie close together, to look at. Never save it after that. */
export async function bringTogether(client: Client, plates: readonly PlateArea[]): Promise<void> {
	const bodies = await measureBodies(client);
	const moves = movesTogether(
		plates.map(({ area }) => area),
		bodies.map(({ bbox: { min, max } }) => [min[0]!, min[1]!, max[0]!, max[1]!]),
	);
	const groups = new Map<string, string[]>();
	for (const [i, { name }] of bodies.entries()) groups.set(moves[i]!.join(), [...(groups.get(moves[i]!.join()) ?? []), name]);
	for (const [move, names] of groups) await command(client, "solid.move", { bodies: names, translate: [...move.split(",").map(Number), 0] });
}

/** Takes the pictures of versions with several plates again that still show them far apart. */
export async function retakePictures(): Promise<void> {
	for (const { id, versions } of await listDesigns())
		for (const { number, plates } of versions) {
			if (!plates || (await versionFile(id, number)).isTogether) continue;
			await oneAtATime(async () => {
				const kept = folderOf(id, number);
				const version = await versionFile(id, number).catch(() => undefined);
				// Deleted meanwhile.
				if (!version) return;
				await withCad(async (client, folder) => {
					await run(client, "open", { path: join(kept, "model.sc") });
					await bringTogether(client, plates);
					await takePictures(client, folder, false);
					for (const view of VIEWS) await rename(join(folder, `${view}.png`), join(kept, `${view}.png`));
				});
				const path = join(kept, "version.json");
				await writeFile(`${path}.tmp`, JSON.stringify({ ...version, isTogether: true }));
				await rename(`${path}.tmp`, path);
			});
			for (const listener of changed) listener();
		}
}

/** Finds the bodies of versions saved before versions kept them. Their files stay as they are. */
export async function findBodies(): Promise<void> {
	for (const { id, versions } of await listDesigns())
		for (const { number, bodies } of versions) {
			if (bodies) continue;
			await oneAtATime(async () => {
				const version = await versionFile(id, number).catch(() => undefined);
				// Deleted meanwhile.
				if (!version) return;
				const kept = folderOf(id, number);
				try {
					const found = await withCad(async (client, folder) => {
						await run(client, "open", { path: join(kept, "model.sc") });
						return bodiesIn(client, folder, await readFile(join(kept, "model.stl")));
					});
					const path = join(kept, "version.json");
					await writeFile(`${path}.tmp`, JSON.stringify({ ...version, bodies: found }));
					await rename(`${path}.tmp`, path);
				} catch (error) {
					// Looked for again at the next start, since the computer may only be short of memory now.
					console.error(`The parts of ${id} v${number} weren't found:`, (error as Error).message);
				}
			});
			for (const listener of changed) listener();
		}
}

/** Cuts each plate out of the version in `folder`, with a picture and geometry checks of its own, and takes the pictures of the whole. */
async function writePlates(
	folder: string,
	areas: readonly PlateArea[],
	paint: readonly Paint[] | undefined,
	nozzle = 0.4,
): Promise<NonNullable<VersionFile["plates"]>> {
	const stl = await readFile(join(folder, "model.stl"));
	const split = areas.length ? splitPlates(stl, areas, paint) : [];
	if (!split.length) return [];
	return withCad(async (client, scratch) => {
		const plates: NonNullable<VersionFile["plates"]> = [];
		for (const { mesh, ...plate } of split) {
			const path = (extension: string) => join(folder, `plate-${plate.number}.${extension}`);
			await writeFile(path("stl"), mesh);
			await run(client, "open", { path: path("stl") });
			const verification = await verify(client, 1, plate.size, { nozzle });
			verification.checks.push(...printability(mesh, nozzle));
			if (plate.paint) await openPainted(client, scratch, mesh, plate.paint);
			await run(client, "screenshot", { view: "iso", source: "model", grid: false, width: 1200, height: 900, path: path("png") });
			plates.push({ ...plate, verification });
		}
		const close = () =>
			together(
				stl,
				split.map(({ area }) => area),
			).stl;
		if (hasBands(paint) && (await paintPictures(folder, close(), paint!, false))) return plates;
		await run(client, "open", { path: join(folder, "model.sc") });
		await bringTogether(client, split);
		await takePictures(client, folder, false);
		return plates;
	});
}

/** The plates of a model file, when it is a 3MF with several. */
export function platesIn(name: string, file: Buffer): PlateArea[] {
	if (!/\.3mf$/i.test(name)) return [];
	try {
		const entries = zipEntries(file);
		const read = (path: string) => {
			const entry = entries.find((entry) => entry.name === path);
			return entry && unzip(entry, MAX_SETTINGS).toString("utf8");
		};
		return readPlates(read(PLATES_FILE), read(BED_FILE));
	} catch {
		// SolidCraft says what is wrong with a damaged file.
		return [];
	}
}
/** The settings in a 3MF are far smaller. */
const MAX_SETTINGS = 16 * 1024 * 1024;

/**
 * Moves a design with every version to another folder. An empty folder stays in its place, so a new design never takes
 * the id that old share links, fit tests and print cards name. Prints keep their own sliced files.
 */
export function putAway(id: string, to: string): Promise<void> {
	return oneAtATime(async () => {
		if ((await versionNumbers(id)).length) {
			await mkdir(to, { recursive: true });
			await rename(join(DESIGNS, id), join(to, id));
			for (const listener of changed) listener();
		}
		await mkdir(join(DESIGNS, id), { recursive: true });
	});
}

/** Puts a design back that `putAway` moved, if it is there. */
export function takeBack(id: string, from: string): Promise<void> {
	return oneAtATime(async () => {
		await rename(join(from, id), join(DESIGNS, id)).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
		});
		for (const listener of changed) listener();
	});
}

/** Makes a design of its own out of another, with the same name and every version, and returns its id. */
export function copyDesign(id: string): Promise<string> {
	return oneAtATime(async () => {
		const numbers = await versionNumbers(id);
		if (!numbers.length) throw new Refused("This design is gone.");
		const copy = await freeId(await designName(id));
		// Written aside first, so that a crash leaves no half design.
		const folder = join(DESIGNS, `.${randomUUID()}`);
		try {
			await cp(join(DESIGNS, id), folder, { recursive: true });
			for (const number of numbers) {
				// Both ids lead a retry to the version it made, which is the original's.
				const { request: _request, fit: _fit, ...version } = await versionFile(id, number);
				await writeFile(join(folder, `v${number}`, "version.json"), JSON.stringify(version));
			}
			await rename(folder, join(DESIGNS, copy));
		} finally {
			await rm(folder, { recursive: true, force: true });
		}
		for (const listener of changed) listener();
		return copy;
	});
}

/** The files to slice, as the agent reads them. A version with plates has one for each and none for the whole, which no printer could take. */
export type InLibrary = { library_file_id: number | null; plates?: { plate: number; name: string; size_mm: number[]; library_file_id: number | null }[] };

/** Puts the STL of a saved version, or of each of its plates, into the studio's library. */
export async function addToLibrary(id: string, version: number): Promise<InLibrary> {
	const add = async (ref: DesignRef, file: string) => addFile(`${fileNameOf(ref)}.stl`, await readFile(join(folderOf(id, version), file))).id;
	const { plates } = await versionFile(id, version);
	if (!plates) return { library_file_id: await add({ id, version }, "model.stl") };
	return {
		library_file_id: null,
		plates: await Promise.all(
			plates.map(async ({ number, name, size }) => ({
				plate: number,
				name,
				size_mm: size,
				library_file_id: await add({ id, version, plate: number }, `plate-${number}.stl`),
			})),
		),
	};
}

/** Like `addToLibrary`, but without a printer there is no library, and every id is null. */
async function libraryFiles(id: string, version: number): Promise<InLibrary> {
	if (hasOwnPrinters()) return addToLibrary(id, version);
	const { plates } = await versionFile(id, version);
	return {
		library_file_id: null,
		...(plates && { plates: plates.map(({ number, name, size }) => ({ plate: number, name, size_mm: size, library_file_id: null })) }),
	};
}

/** A saved version, by default the one the design is on. */
export async function findVersion(id: unknown, version?: unknown): Promise<DesignVersion | undefined> {
	const design = (await listDesigns()).find((design) => design.id === id);
	return design?.versions.find(({ number }) => number === (version ?? currentOf(design)));
}

export const designFile = defineTool({
	name: "design_file",
	description:
		"Get the library file id of a saved design's STL, for slice_model. Puts it into the library if it isn't there yet. A design with plates has one id for each plate instead.",
	parameters: obj({ design_id: str(), version: opt(int({ description: "Default: the one the user is on" })) }),
	execute: async ({ design_id: id, version }) => {
		const found = await findVersion(id, version);
		if (!found) throw new Error("There is no such design or version. list_designs names them.");
		return text({
			design_id: id,
			version: found.number,
			note: found.note,
			size_mm: found.size,
			verification: found.verification,
			...(await libraryFiles(id, found.number)),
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
		if (newest !== undefined && newest !== (save.newest ?? save.base) && !save.anyway) throw new Stale(`v${newest} was saved since you opened v${save.base}.`);
		return withCad(async (client, folder) => {
			await openSource(client, folder, source);
			const { design, version } = await writeVersion(client, {
				design: save.design,
				name,
				kind: designKind(save.kind),
				note,
				request: save.request,
				...(save.base && { from: save.base }),
				...(save.plates && { plates: checkPlates(save.plates) }),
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
		const mesh = await readFile(stl);
		const { isColored } = await colorsOf(client);
		const paint = isColored ? paintOf(await bodiesIn(client, folder, mesh).catch(() => undefined)) : undefined;
		const result = { source: portable(await readJson(json)), stl: mesh.toString("base64"), parameters: rows, problems, ...(paint && { paint }) };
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

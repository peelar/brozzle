import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Design, FitChoice, FitRequest, FitTest } from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import { command, inspect, run } from "./cad.ts";
import { currentVersion, DESIGNS, oneAtATime, readJson, Stale, versionFile, versionNumbers, withCad, writeVersion } from "./designs.ts";
import { fitParameter } from "./fit-geometry.ts";
import { makeStrip } from "./fit-strip.ts";
import { cleanText, Refused } from "./portable.ts";

const folder = resolve(DATA_DIR, "fits");
const choices: FitChoice[] = ["A", "B", "C", "narrow", "wide", "short", "other"];
const isId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
const isDesign = (design: unknown): design is string => typeof design === "string" && /^[a-z0-9][a-z0-9-]*$/.test(design);
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const source = (test: Pick<FitRequest, "design" | "version">) => join(DESIGNS, test.design, `v${test.version}`, "model.sc");

function dimensions(input: unknown): FitRequest {
	if (!input || typeof input !== "object") throw new Refused("Choose a saved design and opening.");
	const { design, version, parameter, widths, height, wall } = input as FitRequest;
	if (!isDesign(design) || !Number.isSafeInteger(version) || version < 1 || typeof parameter !== "string" || !parameter)
		throw new Refused("Choose a saved design and opening.");
	const mm = (value: number, min: number, max: number) =>
		Number.isFinite(value) && value >= min && value <= max && Math.abs(Math.round(value * 100) - value * 100) < 1e-8;
	if (!mm(height, 2, 60) || !mm(wall, 1.2, 10)) throw new Refused("Use a height of 2–60 mm and a wall of 1.2–10 mm, with at most two decimal places.");
	if (
		!Array.isArray(widths) ||
		widths.length !== 3 ||
		!widths.every((w, i) => mm(w, 2, 60) && (!i || Math.round(w * 100) - Math.round(widths[i - 1] * 100) >= 10))
	)
		throw new Refused("Choose three increasing widths from 2 to 60 mm, at least 0.1 mm apart, with at most two decimal places.");
	return { design, version, parameter, widths, height, wall };
}

/** Older versions don't have a parameter index. Inspect their saved source on demand. */
export async function fitParameters(design: string, version: number) {
	if (!isDesign(design) || !Number.isSafeInteger(version) || version < 1 || !(await versionNumbers(design)).includes(version))
		throw new Refused("Choose a saved version.");
	const stored = (await versionFile(design, version)).parameters;
	const parameters =
		stored ??
		(await withCad(async (client) => {
			await run(client, "open", { path: source({ design, version }) });
			return (await inspect(client)).parameters.flatMap(fitParameter);
		}));
	return parameters.filter(({ value }) => value >= 2 && value <= 60);
}

async function current({ design, version }: FitRequest) {
	if (!(await versionNumbers(design)).length) throw new Refused("Choose a saved design.");
	const now = await currentVersion(design);
	if (now !== version) throw new Stale(`Version ${now} is the main version now. Review the opening there before making a new test.`);
}

const changed = new Set<() => void>();
export function onFitsChanged(listener: () => void): () => void {
	changed.add(listener);
	return () => changed.delete(listener);
}

async function save(test: FitTest) {
	const path = join(folder, test.id + ".json");
	await writeFile(path + ".tmp", JSON.stringify(test));
	await rename(path + ".tmp", path);
	for (const listener of changed) listener();
	return test;
}

export async function findFit(id: string): Promise<FitTest | undefined> {
	if (!isId(id)) throw new Refused("Invalid fit test.");
	const test = await readJson<FitTest>(join(folder, id + ".json")).catch((error) => {
		if (!missing(error)) throw error;
	});
	if (!test) return;
	if (!test.result) {
		// A successful change and its result are committed in the same version directory.
		// That remains authoritative even if the studio stops before the index is updated.
		for (const number of isDesign(test.design) ? await versionNumbers(test.design) : []) {
			if (number <= test.version) break;
			const { fit } = await versionFile(test.design, number);
			if (fit?.id === id) test.result = fit.result;
		}
	}
	return test;
}

export async function getFit(id: string): Promise<FitTest> {
	const test = await findFit(id);
	if (!test) throw new Refused("No such fit test.");
	return test;
}

export async function listFits(design?: string): Promise<FitTest[]> {
	if (design !== undefined && !isDesign(design)) throw new Refused("Choose a design.");
	const files = await readdir(folder).catch((error) => {
		if (!missing(error)) throw error;
		return [];
	});
	const tests = await Promise.all(files.filter((name) => name.endsWith(".json")).map((name) => getFit(name.slice(0, -5))));
	return tests.filter((test) => !design || test.design === design).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Gives a design's copy the fit tests of the original. */
export async function copyFits(design: string, copy: string): Promise<void> {
	for (const test of await listFits(design)) {
		const id = randomUUID().replaceAll("-", "");
		await copyFile(join(folder, test.id + ".stl"), join(folder, id + ".stl"));
		await save({ ...test, id, design: copy });
	}
}

export async function fitStl(id: string): Promise<Buffer> {
	await getFit(id);
	return readFile(join(folder, id + ".stl"));
}

export async function createFit(input: unknown, taskId?: string, label?: string): Promise<FitTest> {
	const request = dimensions(input);
	const name = cleanText(label, 60);
	// Tool ids are local to a workspace. Include the geometry so cached STL URLs never alias different strips.
	const id = createHash("sha256")
		.update(JSON.stringify([taskId ?? randomUUID(), request]))
		.digest("hex")
		.slice(0, 32);
	return oneAtATime(async () => {
		const existing = await findFit(id);
		if (existing) return existing;
		await current(request);
		const params = await fitParameters(request.design, request.version);
		const parameter = params.find((p) => p.name === request.parameter);
		if (!parameter) throw new Refused("Choose a named length in millimetres on this version.");
		const strip = await withCad((client, folder) => makeStrip(client, folder, request));
		await mkdir(folder, { recursive: true });
		await writeFile(join(folder, id + ".stl"), strip);
		return save({ ...request, ...(name && { label: name }), id, original: parameter.value, createdAt: new Date().toISOString() });
	});
}

async function applyWidth(client: Client, test: FitTest, width: number) {
	const { parameter } = test;
	await run(client, "open", { path: source(test) });
	const lengths = (await inspect(client)).parameters.flatMap(fitParameter);
	if (!lengths.some((p) => p.name === parameter && p.value === test.original)) throw new Stale("The original length has changed. Make a new fit test.");
	await command(client, "parameters.change", { name: parameter, value: `${width} mm` });
	const { parameters, problems } = await inspect(client);
	const edited = parameters.find((p) => p.name === parameter);
	if (problems.length || !edited || edited.error || edited.unit !== "mm" || edited.value === null || Math.abs(edited.value - width) > 1e-6)
		throw new Refused("That width didn’t rebuild correctly. The design is unchanged.");
}

/** Build the same edit as confirmation, without touching the draft or committing a version. */
export async function previewFit(id: string, choice: string) {
	const test = await getFit(id);
	const width = test.widths[choices.indexOf(choice as FitChoice)];
	if (width === undefined) throw new Refused("Choose A, B or C.");
	return withCad(async (client, folder) => {
		await applyWidth(client, test, width);
		const path = join(folder, "preview.stl");
		await run(client, "export", { path });
		return readFile(path);
	});
}

export async function answerFit(input: unknown): Promise<FitTest> {
	if (!input || typeof input !== "object") throw new Refused("Choose a test result.");
	const { id, choice, printer, material } = input as { id: string; choice: FitChoice; printer?: string; material?: string };
	if (!isId(id) || !choices.includes(choice)) throw new Refused("Choose a test result.");
	return oneAtATime(async () => {
		const test = await getFit(id);
		if (test.result) {
			if (test.result.choice === choice) return test;
			throw new Stale("This fit test already has a result.");
		}
		const result: NonNullable<FitTest["result"]> = { choice, at: new Date().toISOString() };
		const machine = cleanText(printer, 80);
		const filament = cleanText(material, 80);
		if (machine) result.printer = machine;
		if (filament) result.material = filament;
		const width = test.widths[choices.indexOf(choice)];
		if (width !== undefined) {
			await current(test);
			const { design, parameter, version } = test;
			const { name, kind } = await readJson<Pick<Design, "name" | "kind">>(join(DESIGNS, design, "design.json"));
			await withCad(async (client) => {
				await applyWidth(client, test, width);
				result.version = (await versionNumbers(design))[0]! + 1;
				const { targets } = (await versionFile(design, version)).verification ?? {};
				const lengths = (targets?.lengths ?? []).filter((rule) => rule.name !== parameter);
				await writeVersion(client, {
					targets: { ...targets, lengths: [...lengths, { name: parameter, value: width }] },
					design,
					name,
					kind,
					from: version,
					fit: { id, result },
					note: `${test.label ?? parameter}: opening ${width} mm wide, as ${choice} on the test strip.`,
				});
			});
		}
		return save({ ...test, result });
	});
}

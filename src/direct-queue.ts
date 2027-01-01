// A studio preview is always made here, from one saved version. A browser cannot submit printer commands or a file path.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Connection, DesignRef, DirectPrinter, Mode, Paint, Slice, SpoolUse } from "./api.ts";
import { printerCapabilities } from "./capabilities.ts";
import { chooseSpools, colorsIn, spoolsFor } from "./colors.ts";
import { fileNameOf, subjectOf } from "./design-name.ts";
import { createQueue, DESIGNS, listDesigns } from "./designs.ts";
import { fitStl, getFit } from "./fit.ts";
import { filamentPresets } from "./filaments.ts";
import { filamentProblem, hasSeveralSpools, misfit, spoolsOf } from "./lan-print.ts";
import { addFile, addJob, claimPrepared, getFile, getJob, keepPrepared, listJobs, prepared, readChecked } from "./library.ts";
import { getRecord } from "./print-lifecycle.ts";
import { Refused } from "./portable.ts";
import { MODES } from "./presets.ts";
import { ownPrinter } from "./printers.ts";
import { hasSlicer } from "./profiles.ts";
import { type Filament, PROFILES } from "./project.ts";
import { slice } from "./slicer.ts";
import { getSlices, putSlice } from "./slices.ts";

const digest = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
/** Previews from before kept the Bambuddy they were for here. Those can't be queued any more. */
const BACKEND = "lan";
const isRequest = (value: unknown): value is string =>
	typeof value === "string" && /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(value);

export function directPrinters(connection: Connection): DirectPrinter[] {
	if (!printerCapabilities(connection.step).listTargets || !hasSlicer()) return [];
	return connection.printers.flatMap(({ id, name, state, problem }) => {
		if (state === "offline" || problem) return [];
		const own = ownPrinter(id);
		if (!own?.status || own.problem || !Object.hasOwn(PROFILES, own.profile)) return [];
		const trays = own.status.trays.map(({ id, name, type, color }) => ({ id, name, type, color }));
		return [{ id, name, profile: own.profile, trays, filaments: filamentPresets(own.profile) }];
	});
}

function printerFor(connection: Connection, id: unknown) {
	const printer = directPrinters(connection).find((p) => p.id === id);
	if (!printer) throw new Refused("Choose a connected printer with a supported profile.");
	return printer;
}

type Choice = { design: string | null; tray: number };
const isChoice = (value: unknown): value is Choice => {
	const { design, tray } = (value ?? {}) as Partial<Choice>;
	return (design === null || typeof design === "string") && Number.isSafeInteger(tray);
};
/** The colors of a design with the spools the person saw next to them. Every color has one, and each is loaded. */
function colorsFor(paint: readonly Paint[] | undefined, chosen: Choice[], material: string, printer: DirectPrinter) {
	if (!paint) throw new Refused("The colors of this design changed. Open it again.");
	const trayFor = (color: string | null) => chosen.find(({ design }) => design === color)?.tray;
	const colors = colorsIn(paint);
	const loaded = spoolsFor(material, colors.length, printer.trays);
	const spools: SpoolUse[] = chooseSpools(colors, loaded, trayFor);
	if (!spools.length || spools.some(({ design, tray }) => tray !== trayFor(design))) throw new Refused("The spools on the printer changed. Choose them again.");
	return { paint, spools };
}

const serial = createQueue();

export async function preparePrint(connection: Connection, input: unknown): Promise<Slice> {
	if (!input || typeof input !== "object") throw new Refused("Choose a design and printer.");
	const { request, design, version, plate, printer, mode, filament, preset: picked, supports, fit, spools } = input as Record<string, unknown>;
	if (
		!isRequest(request) ||
		typeof design !== "string" ||
		typeof version !== "number" ||
		!Number.isSafeInteger(version) ||
		(plate !== undefined && (!Number.isSafeInteger(plate) || fit !== undefined)) ||
		(fit !== undefined && !isRequest(fit)) ||
		typeof mode !== "string" ||
		!Object.hasOwn(MODES, mode) ||
		typeof filament !== "string" ||
		typeof supports !== "boolean" ||
		(spools !== undefined && !(Array.isArray(spools) && spools.length && spools.every(isChoice)))
	)
		throw new Refused("Invalid print settings.");
	const target = printerFor(connection, printer);
	const savedDefault = target.filaments.find((item) => item.type === filament && item.default);
	const wanted = picked === undefined ? (savedDefault?.name ?? PROFILES[target.profile]!.filaments[filament as Filament]) : picked;
	const preset = target.filaments.find(({ name, type }) => name === wanted && type === filament)?.name;
	if (preset === undefined)
		throw new Refused(picked === undefined ? "Choose a material supported by this printer." : "Choose a filament profile for this printer and material.");
	const settings = JSON.stringify([
		design,
		version,
		target.id,
		target.profile,
		mode,
		filament,
		supports,
		...(fit ? [fit] : []),
		...(plate === undefined ? [] : [{ plate }]),
		...(spools ? [{ spools }] : []),
		{ preset },
	]);
	return serial(async () => {
		const old = prepared(request);
		const known = getSlices().find((s) => s.id === request);
		if (old || known) {
			if (old?.backend === BACKEND && old.settings === settings && known?.direct) return known;
			throw new Refused("Slice the design again.");
		}
		const saved = (await listDesigns()).find((item) => item.id === design);
		const selected = saved?.versions.find((v) => v.number === version);
		if (!saved || !selected) throw new Refused("Choose a saved design version.");
		const ref: DesignRef = { id: design, version, ...(plate !== undefined && { plate: plate as number }) };
		const part = plate === undefined ? selected : selected.plates?.find(({ number }) => number === plate);
		if (!part || (selected.plates && !fit && plate === undefined)) throw new Refused("Choose a plate of this design.");
		const strip = fit ? await getFit(fit) : undefined;
		if (strip && (strip.design !== design || strip.version !== version)) throw new Refused("Choose a test from this design version.");
		const name = fileNameOf(ref) + (strip ? `-${strip.sample ? "sample" : "fit"}-${strip.id.slice(0, 8)}` : "");
		const title = strip
			? `${strip.sample ? "Fit samples" : "Fit strip"} · ${saved.name} v${version} · ${strip.widths.join(" / ")} mm`
			: subjectOf(name, ref, [saved]).name;
		const colors = spools && !strip ? colorsFor(part.paint, spools, filament, target) : undefined;
		const direct = { title, printer: target.id, name: target.name, material: filament, warnings: [] };
		let preview: Slice = {
			id: request,
			chat: "",
			...(strip && { fit: strip.id }),
			file: `${name}.stl`,
			design: ref,
			mode: mode as Mode,
			profile: target.profile,
			filament: preset,
			status: "slicing",
			stage: null,
			progress: null,
			minutes: null,
			grams: null,
			libraryFileId: null,
			at: new Date().toISOString(),
			direct,
			...(colors && { spools: colors.spools }),
		};
		const update = (changes: Partial<Slice>) => putSlice((preview = { ...preview, ...changes }));
		try {
			const model = strip
				? await fitStl(strip.id)
				: await readFile(join(DESIGNS, design, `v${version}`, ref.plate === undefined ? "model.stl" : `plate-${ref.plate}.stl`));
			await putSlice(preview);
			const result = await slice(
				model,
				name,
				{
					printer: target.profile,
					mode: preview.mode,
					filament: preset,
					plate: "Textured PEI Plate",
					verification: strip ? undefined : part.verification,
					settings: { enable_support: supports ? "1" : "0" },
					colors,
				},
				(progress, stage) => {
					if (progress !== preview.progress || stage !== preview.stage) void update({ progress, stage });
				},
			).catch((error) => {
				throw new Refused(error instanceof Error && !("code" in error) ? error.message : "The slicer could not slice this model.");
			});
			const file = addFile(`${name}.gcode.3mf`, result.file, {
				...result.facts,
				mode: preview.mode,
				...(strip ? { fit: strip.id } : { source: { design, version, ...(ref.plate !== undefined && { plate: ref.plate }) } }),
			});
			keepPrepared({ slice: request, backend: BACKEND, settings, fileId: file.id, sha256: digest(result.file) });
			await update({
				status: "done",
				progress: 100,
				minutes: result.facts.minutes,
				grams: result.facts.grams,
				libraryFileId: file.id,
				...(result.facts.colorCost && { colorCost: result.facts.colorCost }),
				direct: { ...direct, warnings: result.facts.warnings ?? [] },
			});
			return preview;
		} catch (error) {
			const message = error instanceof Refused ? error.message : "Could not save this print. Check the studio library and try again.";
			await update({ status: "failed", error: message });
			throw new Refused(message);
		}
	});
}

function heldLocal({ fileId, sha256 }: { fileId: number; sha256: string }, printer: DirectPrinter, trayId: unknown) {
	const file = getFile(fileId);
	const target = ownPrinter(printer.id);
	if (!file || file.sha256 !== sha256 || !target?.status) throw new Refused("Check the printer and slice the design again.");
	try {
		readChecked(file);
	} catch {
		throw new Refused("The library changed. Slice the design again.");
	}
	const wrong = misfit(file, printer.id);
	if (wrong) throw new Refused(wrong);
	const queued = { fileId, printerId: printer.id, printerName: printer.name };
	if (hasSeveralSpools(file)) {
		const spools = spoolsOf(file, target.status.trays);
		if (!spools || spools.some(({ id }, n) => id !== file.facts!.filaments![n]!.tray))
			throw new Refused("The spools on the printer changed. Slice the design again to choose them.");
		return { ...queued, trays: spools };
	}
	const trays = target.status.trays.filter((t) => !filamentProblem(file, t));
	if (trayId === undefined && trays.length > 1) throw new Refused("Choose which spool to use.");
	const tray = trayId === undefined ? trays[0] : trays.find((t) => t.id === trayId);
	if (!tray) throw new Refused(`Choose a loaded ${file.facts!.filamentType} spool on ${printer.name}.`);
	return { ...queued, trays: [tray] };
}

const enqueue = createQueue();
export async function enqueuePrint(connection: Connection, input: unknown) {
	if (!input || typeof input !== "object") throw new Refused("Choose a prepared print.");
	const { request, slice: id, tray } = input as Record<string, unknown>;
	if (!isRequest(request) || !isRequest(id) || (tray !== undefined && !Number.isSafeInteger(tray))) throw new Refused("Invalid queue request.");
	return enqueue(async () => {
		const row = prepared(id);
		const preview = getSlices().find((s) => s.id === id);
		if (!row || row.backend !== BACKEND || !preview?.direct || preview.status !== "done" || preview.libraryFileId !== row.fileId)
			throw new Refused("Slice this version again for the current printer.");
		if (row.job !== null) {
			// A crash can leave slices.json behind the committed job.
			if (preview.direct.queueItemId !== row.job) await putSlice({ ...preview, direct: { ...preview.direct, queueItemId: row.job } });
			return { queueItemId: row.job };
		}
		if (row.request !== null) throw new Refused("Check the queue before trying again. The last request may have succeeded.");
		const printer = printerFor(connection, preview.direct.printer);
		if (printer.profile !== preview.profile || printer.name !== preview.direct.name) throw new Refused("The printer changed. Slice the design again.");
		const job = claimPrepared(id, request, heldLocal(row, printer, tray ?? preview.spools?.[0]?.tray));
		if (job === "duplicate") throw new Refused("This print request has already been submitted.");
		await putSlice({ ...preview, direct: { ...preview.direct, queueItemId: job } });
		return { queueItemId: job };
	});
}

/**
 * Queues the sliced file of a print in the history again, on the printer it printed on, and returns the held job. It
 * starts nothing: the job waits for the approval card like any other.
 */
export function queueReprint(input: unknown): number {
	const id = input && typeof input === "object" && "record" in input ? input.record : undefined;
	const record = typeof id === "number" && Number.isSafeInteger(id) ? getRecord(id) : undefined;
	if (!record?.endedAt) throw new Refused("Choose a finished print.");
	const file = record.fileId === null ? undefined : getFile(record.fileId);
	if (!file?.facts) throw new Refused("The studio doesn't have the sliced file of this print.");
	try {
		readChecked(file);
	} catch {
		throw new Refused("The sliced file changed in the library. Slice it again.");
	}
	const printer = ownPrinter(record.printerId);
	if (!printer?.status) throw new Refused(`${record.printerName} isn't connected. Check it in Settings.`);
	if (printer.problem) throw new Refused(`${printer.name}: ${printer.problem}`);
	const wrong = misfit(file, printer.id);
	if (wrong) throw new Refused(wrong);
	// A second tap finds the job of the first.
	const held = listJobs().find((job) => job.state === "held" && job.fileId === file.id && job.printerId === printer.id);
	if (held) return held.id;
	const queued = { fileId: file.id, printerId: printer.id, printerName: printer.name };
	if (hasSeveralSpools(file)) {
		const spools = spoolsOf(file, printer.status.trays);
		if (!spools) throw new Refused(`${printer.name} doesn't have the spools of that print any more. Load them, or slice the design again.`);
		return addJob({ ...queued, trays: spools }).id;
	}
	const trays = printer.status.trays.filter((tray) => !filamentProblem(file, tray));
	const before = record.jobId === null ? undefined : getJob(record.jobId);
	const tray = trays.find(({ id }) => id === before?.tray) ?? trays[0];
	if (!tray) throw new Refused(`Load ${file.facts.filamentType} on ${printer.name} first.`);
	return addJob({ ...queued, trays: [tray] }).id;
}

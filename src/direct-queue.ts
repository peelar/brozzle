// A studio preview is always made here, from one saved version. A browser cannot submit printer commands or a file path.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Connection, DirectPrinter, Mode, Slice } from "./api.ts";
import { api, getAccess, type QueueItem, upload } from "./bambuddy.ts";
import { printerCapabilities } from "./capabilities.ts";
import { createQueue, DESIGNS, listDesigns } from "./designs.ts";
import { fitStl, getFit } from "./fit.ts";
import { filamentProblem, misfit } from "./lan-print.ts";
import { addFile, addJob, claimPrepared, getFile, getJob, keepPrepared, listJobs, prepared, readChecked, recordQueued } from "./library.ts";
import { getRecord } from "./print-history.ts";
import { Refused } from "./portable.ts";
import { MODES } from "./presets.ts";
import { hasOwnPrinters, ownPrinter } from "./printers.ts";
import { hasSlicer } from "./profiles.ts";
import { FILAMENT_NAMES, type Filament, PROFILES } from "./project.ts";
import { slice } from "./slicer.ts";
import { getSlices, putSlice } from "./slices.ts";

const digest = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const backend = () => (hasOwnPrinters() ? "lan" : digest(getAccess().url));
const isRequest = (value: unknown): value is string =>
	typeof value === "string" && /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(value);

export function directPrinters(connection: Connection): DirectPrinter[] {
	if (!printerCapabilities(connection.step).listTargets || !hasSlicer() || (connection.through === "lan") !== hasOwnPrinters()) return [];
	return connection.printers.flatMap(({ id, name, model, state, problem }) => {
		if (state === "offline" || problem) return [];
		const own = connection.through === "lan" ? ownPrinter(id) : undefined;
		if (connection.through === "lan" && (!own?.status || own.problem)) return [];
		const short = model?.replace(/^Bambu Lab /, "");
		const profile = own?.profile ?? `Bambu Lab ${short === "X1C" ? "X1 Carbon" : short} 0.4 nozzle`;
		if (!Object.hasOwn(PROFILES, profile)) return [];
		const trays = own?.status?.trays.map(({ id, name, type, color }) => ({ id, name, type, color })) ?? [];
		return [{ id, name, profile, trays }];
	});
}

function printerFor(connection: Connection, id: unknown) {
	const printer = directPrinters(connection).find((p) => p.id === id);
	if (!printer) throw new Refused("Choose a connected printer with a supported profile.");
	return printer;
}

const serial = createQueue();

export async function preparePrint(connection: Connection, input: unknown): Promise<Slice> {
	if (!input || typeof input !== "object") throw new Refused("Choose a design and printer.");
	const { request, design, version, printer, mode, filament, supports, fit } = input as Record<string, unknown>;
	if (
		!isRequest(request) ||
		typeof design !== "string" ||
		typeof version !== "number" ||
		!Number.isSafeInteger(version) ||
		(fit !== undefined && !isRequest(fit)) ||
		typeof mode !== "string" ||
		!Object.hasOwn(MODES, mode) ||
		!FILAMENT_NAMES.includes(filament as Filament) ||
		typeof supports !== "boolean"
	)
		throw new Refused("Invalid print settings.");
	const target = printerFor(connection, printer);
	const preset = PROFILES[target.profile]!.filaments[filament as Filament];
	if (!preset) throw new Refused("Choose a material supported by this printer.");
	const source = backend();
	const settings = JSON.stringify([design, version, target.id, target.profile, mode, filament, supports, ...(fit ? [fit] : [])]);
	return serial(async () => {
		const old = prepared(request);
		const known = getSlices().find((s) => s.id === request);
		if (old || known) {
			if (old?.backend === source && old.settings === settings && known?.direct) return known;
			throw new Refused("Prepare a new preview.");
		}
		const saved = (await listDesigns()).find((item) => item.id === design);
		const selected = saved?.versions.find((v) => v.number === version);
		if (!saved || !selected) throw new Refused("Choose a saved design version.");
		const strip = fit ? await getFit(fit) : undefined;
		if (strip && (strip.design !== design || strip.version !== version)) throw new Refused("Choose a test from this design version.");
		const name = `${design}-v${version}` + (strip ? `-fit-${strip.id.slice(0, 8)}` : "");
		const title = strip ? `Fit strip · ${saved.name} v${version} · ${strip.widths.join(" / ")} mm` : `${saved.name} v${version}`;
		const direct = { title, printer: target.id, name: target.name, material: filament as Filament, warnings: [] };
		let preview: Slice = {
			id: request,
			chat: "",
			...(strip && { fit: strip.id }),
			file: `${name}.stl`,
			design: { id: design, version },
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
		};
		const update = (changes: Partial<Slice>) => putSlice((preview = { ...preview, ...changes }));
		try {
			const model = strip ? await fitStl(strip.id) : await readFile(join(DESIGNS, design, `v${version}`, "model.stl"));
			await putSlice(preview);
			const result = await slice(
				model,
				name,
				{
					printer: target.profile,
					mode: preview.mode,
					filament: preset,
					plate: "Textured PEI Plate",
					verification: strip ? undefined : selected.verification,
					settings: { enable_support: supports ? "1" : "0" },
				},
				(progress, stage) => {
					if (progress !== preview.progress || stage !== preview.stage) void update({ progress, stage });
				},
			).catch((error) => {
				throw new Refused(error instanceof Error && !("code" in error) ? error.message : "The slicer could not prepare this model.");
			});
			if (source !== backend()) throw new Refused("The printer connection changed. Prepare it again.");
			const filename = `${name}.gcode.3mf`;
			const file = hasOwnPrinters()
				? addFile(filename, result.file, { ...result.facts, mode: preview.mode, ...(!strip && { source: { design, version } }) })
				: await upload(new File([new Uint8Array(result.file)], filename));
			if (source !== backend()) throw new Refused("The printer connection changed. Prepare it again.");
			keepPrepared({ slice: request, backend: source, settings, fileId: file.id, sha256: digest(result.file) });
			await update({
				status: "done",
				progress: 100,
				minutes: result.facts.minutes,
				grams: result.facts.grams,
				libraryFileId: file.id,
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
	if (!file || file.sha256 !== sha256 || !target?.status) throw new Refused("Check the printer and prepare the print again.");
	try {
		readChecked(file);
	} catch {
		throw new Refused("The library changed. Prepare the print again.");
	}
	const wrong = misfit(file, printer.id);
	if (wrong) throw new Refused(wrong);
	const trays = target.status.trays.filter((t) => !filamentProblem(file, t));
	if (trayId === undefined && trays.length > 1) throw new Refused("Choose which spool to use.");
	const tray = trayId === undefined ? trays[0] : trays.find((t) => t.id === trayId);
	if (!tray) throw new Refused(`Choose a loaded ${file.facts!.filamentType} spool on ${printer.name}.`);
	return { fileId, printerId: printer.id, printerName: printer.name, tray: tray.id, trayName: tray.name };
}

const enqueue = createQueue();
export async function enqueuePrint(connection: Connection, input: unknown) {
	if (!input || typeof input !== "object") throw new Refused("Choose a prepared print.");
	const { request, slice: id, tray } = input as Record<string, unknown>;
	if (!isRequest(request) || !isRequest(id) || (tray !== undefined && !Number.isSafeInteger(tray))) throw new Refused("Invalid queue request.");
	return enqueue(async () => {
		const row = prepared(id);
		const preview = getSlices().find((s) => s.id === id);
		if (!row || row.backend !== backend() || !preview?.direct || preview.status !== "done" || preview.libraryFileId !== row.fileId)
			throw new Refused("Prepare this version again for the current printer.");
		if (row.job !== null) {
			// A crash can leave slices.json behind the committed job.
			if (preview.direct.queueItemId !== row.job) await putSlice({ ...preview, direct: { ...preview.direct, queueItemId: row.job } });
			return { queueItemId: row.job };
		}
		if (row.request !== null) throw new Refused("Check the queue before trying again. The last request may have succeeded.");
		const printer = printerFor(connection, preview.direct.printer);
		if (printer.profile !== preview.profile || printer.name !== preview.direct.name) throw new Refused("The printer changed. Prepare it again.");
		const local = hasOwnPrinters() ? heldLocal(row, printer, tray) : undefined;
		if (!local) {
			const file = await api<{ file_hash: string }>(`/library/files/${row.fileId}`).catch(() => {
				throw new Refused("Could not verify the print file in Bambuddy. Check the connection and try again.");
			});
			if (row.backend !== backend() || file.file_hash !== row.sha256) throw new Refused("The library changed. Prepare the print again.");
		}
		const claim = claimPrepared(id, request, local);
		if (claim === "duplicate") throw new Refused("This print request has already been submitted.");
		let job: number;
		if (claim === "claimed") {
			const item = await api<QueueItem>("/queue/", { method: "POST", body: { library_file_id: row.fileId, printer_id: printer.id, manual_start: true } }).catch(
				() => {
					throw new Refused("Check the queue in Bambuddy. The last request may have succeeded.");
				},
			);
			if (!item.manual_start || item.printer_id !== printer.id || item.library_file_id !== row.fileId) throw new Refused("Check the print queue in Bambuddy.");
			job = item.id;
			recordQueued(id, job);
		} else job = claim;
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
	const trays = printer.status.trays.filter((tray) => !filamentProblem(file, tray));
	const before = record.jobId === null ? undefined : getJob(record.jobId);
	const tray = trays.find(({ id }) => id === before?.tray) ?? trays[0];
	if (!tray) throw new Refused(`Load ${file.facts.filamentType} on ${printer.name} first.`);
	return addJob({ fileId: file.id, printerId: printer.id, printerName: printer.name, tray: tray.id, trayName: tray.name }).id;
}

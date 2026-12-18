// Where files and prints go: to printers the studio works by itself, or through Bambuddy when none is connected directly.
import { download, upload } from "./bambuddy.ts";
import { addFile, gcodeOf, isOwn } from "./library.ts";
import { hasBambuddy } from "./print-job.ts";
import { hasOwnPrinters, ownPrinters } from "./printers.ts";
import { machineOf } from "./profiles.ts";

/** Without a way to a printer the studio designs, and everything that needs a printer or a library is left out. */
export const hasPrinter = () => hasOwnPrinters() || hasBambuddy();

/** Puts a file into the library that slicing and the queue work from. */
export const keepFile = async (file: File): Promise<number> =>
	hasOwnPrinters() ? addFile(file.name, new Uint8Array(await file.arrayBuffer())).id : (await upload(file)).id;

/** The G-code in a sliced file. What was sliced for one of the two stays readable with the other. */
export const gcode = async (id: number): Promise<Buffer> => (isOwn(id) ? gcodeOf(id) : Buffer.from(await download(`/library/files/${id}/gcode`)));

function spaceOf(profile: string): string {
	try {
		return `, prints up to ${machineOf(profile).space.join(" x ")} mm`;
	} catch {
		return "";
	}
}
/** The studio's own printers, for the instructions of the agent and the designer. */
export const printerLines = () =>
	ownPrinters()
		.map(({ id, name, profile }) => `- ${JSON.stringify(name)}, printer id ${id}, profile ${JSON.stringify(profile)}${spaceOf(profile)}`)
		.join("\n");

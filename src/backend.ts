import { download, upload } from "./bambuddy.ts";
import { addFile, gcodeOf, isOwn } from "./library.ts";
import { hasBambuddy } from "./print-job.ts";
import { hasOwnPrinters, ownPrinters } from "./printers.ts";
import { machineOf } from "./profiles.ts";

/** Without a way to a printer the studio designs, and everything that needs a printer or a library is left out. */
export const hasPrinter = () => hasOwnPrinters() || hasBambuddy();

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
/** What the agent and the designer design for while they know no printer of the user's. */
export const UNKNOWN_PRINTER = "Unless the user names their printer, design for a 256 x 256 x 256 mm build volume and a 0.4 mm nozzle.";

export const printerLines = () =>
	ownPrinters()
		.map(({ id, name, profile }) => `- ${JSON.stringify(name)}, printer id ${id}, profile ${JSON.stringify(profile)}${spaceOf(profile)}`)
		.join("\n");

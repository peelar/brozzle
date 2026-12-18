// Pictures from the cameras of the studio's own printers, kept on the disk for later. Taking one only reads the camera.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./auth.ts";
import { ownPrinter, photo } from "./printers.ts";

const FOLDER = join(DATA_DIR, "photos");
const NAME = /^[a-f0-9-]{36}\.jpg$/;

/**
 * Takes one picture and keeps it, under the name it returns. Undefined for a printer whose camera sends no pictures, or
 * when the camera didn't answer: a missing picture never stops what asked for it.
 */
export async function takePhoto(printerId: number): Promise<string | undefined> {
	const data = await liveStill(printerId);
	if (!data) return undefined;
	const name = `${randomUUID()}.jpg`;
	mkdirSync(FOLDER, { recursive: true });
	writeFileSync(join(FOLDER, `${name}.tmp`), data);
	renameSync(join(FOLDER, `${name}.tmp`), join(FOLDER, name));
	return name;
}

/**
 * What the camera sees now, as JPEG, for the live view and for keeping. Every viewer, the print watcher and the photo at
 * a print's end share one connection to the camera and a still for a second, so more of them don't ask it for more.
 */
export async function liveStill(printerId: number): Promise<Buffer | undefined> {
	if (!ownPrinter(printerId)?.hasPhotos) return undefined;
	const data = await photo(printerId).catch((error: Error) => {
		// The message may name the printer's address, so it goes to the log without it.
		console.error("The camera sent no picture:", (error as { code?: unknown }).code ?? error.name);
		return undefined;
	});
	return data?.[0] === 0xff && data[1] === 0xd8 ? data : undefined;
}

/** A kept picture, as JPEG. */
export function readPhoto(name: string): Buffer | undefined {
	if (!NAME.test(name)) return undefined;
	try {
		return readFileSync(join(FOLDER, name));
	} catch {
		return undefined;
	}
}

// How an engine gets into engines/: written next to its place and moved there when it is complete.
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { ENGINES } from "../src/web.ts";

/** Below this, compressing isn't worth a second file. */
const SMALL = 64 * 1024;
const COMPRESSIBLE = /\.(?:wasm|m?js|tar|txt|otf|ttf)$/;

/** Large files are kept compressed only: the server sends them as they are. */
export async function keep(folder: string, name: string, data: Buffer, gzip?: Buffer): Promise<void> {
	if (name.split("/").includes("..")) throw new Error(`Unsafe name in the archive: ${name}`);
	const path = join(folder, name);
	await mkdir(dirname(path), { recursive: true });
	if (data.length < SMALL || !COMPRESSIBLE.test(name)) await writeFile(path, data);
	else await writeFile(`${path}.gz`, gzip ?? gzipSync(data, { level: 9 }));
}

/** `pin` says what is installed, so that the same one isn't installed again. */
export async function install(id: string, pin: object, write: (folder: string) => Promise<void>): Promise<void> {
	const folder = join(ENGINES, id);
	const stamp = JSON.stringify(pin);
	if ((await readFile(join(folder, "pin.json"), "utf8").catch(() => "")) === stamp) return console.log(`${id}: already installed`);
	const draft = `${folder}.new`;
	await rm(draft, { recursive: true, force: true });
	await write(draft);
	await writeFile(join(draft, "pin.json"), stamp);
	await rm(folder, { recursive: true, force: true });
	await rename(draft, folder);
	console.log(`${id}: installed in ${folder}`);
}

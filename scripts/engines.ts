// Installs the engines the browser runs into engines/, from the addresses and checksums in src/engines.json.
// They stay out of git and out of the web app's bundle. Each is a program of its own, with its own license.
//   npm run engines              both
//   npm run engines -- slicer    one
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import pins from "../src/engines.json" with { type: "json" };
import { ENGINES } from "../src/web.ts";
import { asGzip, unzip, zipEntries } from "../src/zip.ts";

type Download = { url: string; sha256: string };
type Pin = { files?: Record<string, Download>; archive?: Download & { folder: string } };

/** Below this, compressing isn't worth a second file. */
const SMALL = 64 * 1024;
const COMPRESSIBLE = /\.(?:wasm|m?js|tar|txt|otf|ttf)$/;

async function download({ url, sha256 }: Download): Promise<Buffer> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`${url} answered ${response.status}`);
	const data = Buffer.from(await response.arrayBuffer());
	const found = createHash("sha256").update(data).digest("hex");
	if (found !== sha256) throw new Error(`${url} has the SHA-256 ${found}, not the pinned ${sha256}`);
	return data;
}

/** Large files are kept compressed only: the server sends them as they are. */
async function keep(folder: string, name: string, data: Buffer, gzip?: Buffer): Promise<void> {
	if (name.split("/").includes("..")) throw new Error(`Unsafe name in the archive: ${name}`);
	const path = join(folder, name);
	await mkdir(dirname(path), { recursive: true });
	if (data.length < SMALL || !COMPRESSIBLE.test(name)) await writeFile(path, data);
	else await writeFile(`${path}.gz`, gzip ?? gzipSync(data, { level: 9 }));
}

async function install(id: string, pin: Pin): Promise<void> {
	const folder = join(ENGINES, id);
	const stamp = JSON.stringify(pin);
	if ((await readFile(join(folder, "pin.json"), "utf8").catch(() => "")) === stamp) return console.log(`${id}: already installed`);
	console.log(`${id}: downloading`);
	const draft = `${folder}.new`;
	await rm(draft, { recursive: true, force: true });
	if (pin.archive) {
		const { folder: prefix } = pin.archive;
		for (const entry of zipEntries(await download(pin.archive))) {
			if (entry.name.startsWith(prefix)) await keep(draft, entry.name.slice(prefix.length), unzip(entry), asGzip(entry));
		}
	}
	for (const [name, file] of Object.entries(pin.files ?? {})) await keep(draft, name, await download(file));
	await writeFile(join(draft, "pin.json"), stamp);
	await rm(folder, { recursive: true, force: true });
	await rename(draft, folder);
	console.log(`${id}: installed in ${folder}`);
}

const wanted = process.argv.slice(2);
const unknown = wanted.filter((id) => !Object.hasOwn(pins, id));
if (unknown.length) throw new Error(`There is no engine ${unknown.join(", ")}. Choose from ${Object.keys(pins).join(", ")}`);
await mkdir(ENGINES, { recursive: true });
for (const [id, pin] of Object.entries(pins)) if (!wanted.length || wanted.includes(id)) await install(id, pin);

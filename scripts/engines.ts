// Installs the engines the browser runs into engines/, from the addresses and checksums in src/engines.json.
// They stay out of git and out of the web app's bundle. Each is a program of its own, with its own license.
//   npm run engines              all of them
//   npm run engines -- slicer    one
// The CAD engine isn't published anywhere. `npm run cad` builds it.
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import pins from "../src/engines.json" with { type: "json" };
import { asGzip, unzip, zipEntries } from "../src/zip.ts";
import { install, keep } from "./install.ts";

type Download = { url: string; sha256: string };
type Pin = { files?: Record<string, Download>; archive?: Download & { folder: string } };

/** Tries again for about a minute when the host is busy or the connection breaks. Any other answer won't change. */
async function get(url: string): Promise<Buffer> {
	for (let wait = 4; ; wait *= 2) {
		let problem: string;
		try {
			const response = await fetch(url);
			if (response.ok) return Buffer.from(await response.arrayBuffer());
			problem = `answered ${response.status}`;
			if (response.status < 500 && response.status !== 429) wait = Infinity;
		} catch (error) {
			problem = `failed: ${(error as Error).message}`;
		}
		if (wait > 32) throw new Error(`${url} ${problem}`);
		console.log(`${url} ${problem}. Trying again in ${wait} s`);
		await sleep(wait * 1000);
	}
}

async function download({ url, sha256 }: Download): Promise<Buffer> {
	const data = await get(url);
	const found = createHash("sha256").update(data).digest("hex");
	if (found !== sha256) throw new Error(`${url} has the SHA-256 ${found}, not the pinned ${sha256}`);
	return data;
}

const { cad: _, ...published } = pins;
const wanted = process.argv.slice(2);
const unknown = wanted.filter((id) => !Object.hasOwn(published, id));
if (unknown.length) throw new Error(`There is no engine ${unknown.join(", ")} to download. Choose from ${Object.keys(published).join(", ")}`);
for (const [id, pin] of Object.entries<Pin>(published)) {
	if (wanted.length && !wanted.includes(id)) continue;
	await install(id, pin, async (folder) => {
		console.log(`${id}: downloading`);
		if (pin.archive) {
			const { folder: prefix } = pin.archive;
			for (const entry of zipEntries(await download(pin.archive))) {
				if (entry.name.startsWith(prefix)) await keep(folder, entry.name.slice(prefix.length), unzip(entry), asGzip(entry));
			}
		}
		for (const [name, file] of Object.entries(pin.files ?? {})) await keep(folder, name, await download(file));
	});
}

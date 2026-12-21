// Package only the built app and pinned engines. Never copy a studio's data directory.
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { ENGINES, enginePolicy, installed, PAGE, TYPES } from "../src/web.ts";
import pins from "../src/engines.json" with { type: "json" };

const out = "public";
const size = 20 * 1024 * 1024; // Cloudflare caps each static asset at 25 MiB.
const files: Record<string, object> = {};
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");
async function add(path: string, data: Buffer, gzip = false) {
	// The app keeps this browser's designs in one library when the page carries this mark.
	if (path === "/index.html") {
		const page = data.toString().replace('<html lang="en">', '<html lang="en" data-library="guest">');
		if (!page.includes("data-library")) throw new Error('index.html has no <html lang="en"> to mark');
		data = Buffer.from(page);
	}
	const chunks: string[] = [];
	for (let start = 0; start < data.length; start += size) {
		const part = data.subarray(start, start + size);
		const name = sha(part) + ".bin";
		await writeFile(join(out, name), part);
		chunks.push(name);
	}
	const html = path.endsWith(".html") ? data.toString() : "";
	const policy = path.startsWith("/engines/") ? enginePolicy("studio.invalid", html) : PAGE;
	files[path] = { chunks, gzip, policy, etag: sha(data), type: TYPES[extname(path)] ?? "application/octet-stream" };
}
async function tree(dir: string, prefix: string) {
	for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
		if (!entry.isFile() || entry.name === "pin.json") continue;
		const source = join(entry.parentPath, entry.name);
		const path = prefix + source.slice(dir.length + 1);
		await add(path.replace(/\.gz$/, ""), await readFile(source), path.endsWith(".gz"));
	}
}

await rm(out, { recursive: true, force: true });
await mkdir(out);
await tree(".web", "/");
await tree("landing", "/");
await add("/buttons.css", await readFile("../web/src/buttons.css"));
const fromWeb = createRequire(new URL("../web/package.json", import.meta.url));
await add("/archivo.woff2", await readFile(fromWeb.resolve("@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2")));
await add("/marker.woff2", await readFile(fromWeb.resolve("@fontsource/sedgwick-ave-display/files/sedgwick-ave-display-latin-400-normal.woff2")));
const engines = await installed();
for (const [id, pin] of Object.entries(pins)) {
	const dir = join(ENGINES, id);
	if (JSON.stringify(JSON.parse(await readFile(join(dir, "pin.json"), "utf8"))) !== JSON.stringify(pin))
		throw new Error(`Rebuild the ${id} engine before deploying.`);
	await tree(dir, `/engines/${id}/`);
	if (!files[`/engines/${id}/${pin.entry}`]) throw new Error(`${id} is incomplete`);
}
await add("/engines/index.json", Buffer.from(JSON.stringify(engines)));
await writeFile("manifest.json", JSON.stringify(files));
console.log(`Packed ${Object.keys(files).length} files for the browser studio.`);

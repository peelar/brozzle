// Puts the built web app and the installed engines into standalone/, for any static host at the root of an address.
// There is no chat and no printer there: designs stay in the visitor's browser. Build the web app first.
import { cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { ENGINES, installed } from "../src/web.ts";

const OUT = fileURLToPath(new URL("../standalone", import.meta.url));
await rm(OUT, { recursive: true, force: true });
await cp(fileURLToPath(new URL("../web/dist", import.meta.url)), OUT, { recursive: true });
// Hosts answer an unknown address, such as /designs, with this one.
await cp(join(OUT, "index.html"), join(OUT, "404.html"));

const engines = await installed();
// Standalone has no chat and needs no speech model.
delete engines.speech;
for (const id of Object.keys(engines)) await cp(join(ENGINES, id), join(OUT, "engines", id), { recursive: true });
for (const entry of await readdir(join(OUT, "engines"), { recursive: true })) {
	const path = join(OUT, "engines", entry);
	if (!path.endsWith(".gz")) continue;
	await writeFile(path.slice(0, -3), gunzipSync(await readFile(path)));
	await rm(path);
}
await writeFile(join(OUT, "engines/index.json"), JSON.stringify(engines));
console.log(`${OUT} with ${Object.keys(engines).join(", ")}`);

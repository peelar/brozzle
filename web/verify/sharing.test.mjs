// Exercise the actual sharing code and the installed WASM engine. No studio or printer needed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { Design, initSync } from "../../engines/cad/brozzle_cad.js";
import { makeShare, readShare } from "../../src/portable.ts";
import { readLink, shareFile, shareLink } from "../src/share.ts";
import { checkMesh } from "./geometry.mjs";

globalThis.location = new URL("https://example.org");
initSync({ module: gunzipSync(readFileSync(new URL("../../engines/cad/brozzle_cad_bg.wasm.gz", import.meta.url))) });

for (const name of ["block.sc", "plate.json", "block.step", "block.stp", "block.stl", "block.3mf"]) {
	test(name + " keeps its geometry through both a share link and a file", async () => {
		const bytes = readFileSync(new URL("./fixtures/" + name.replace(".stp", ".step"), import.meta.url));
		const original = new Design(bytes, name);
		const source = JSON.parse(new TextDecoder().decode(original.source()));
		original.free();
		const share = makeShare("Example", "one-off", "Round trip", source);
		const link = await shareLink(share, "/open");
		assert.ok(link, "this small fixture must fit in a link");
		for (const decoded of [readShare(await shareFile(share).text()), await readLink(new URL(link).hash)]) {
			const copy = new Design(new TextEncoder().encode(JSON.stringify(decoded.design)), "copy.json");
			try {
				const editable = name === "plate.json" || name === "block.sc";
				if (editable) copy.change(JSON.stringify({ span: "44 mm" }));
				checkMesh(copy.stl(), editable ? 44 : 30, name === "plate.json");
			} finally {
				copy.free();
			}
		}
	});
}

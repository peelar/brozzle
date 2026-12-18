// Only a person starts a print. What can start one, or open a printer, stays in the files that are meant to.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { isBuiltin, stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { it } from "node:test";
import { init, parse } from "es-module-lexer";

const files = ["src", "scripts"].flatMap((folder) =>
	readdirSync(new URL(`../${folder}/`, import.meta.url), { recursive: true, encoding: "utf8" })
		.filter((name) => name.endsWith(".ts"))
		.map((name) => ({ name: `${folder}/${name}`, text: readFileSync(new URL(`../${folder}/${name}`, import.meta.url), "utf8") })),
);
/** The files whose code, comments aside, has this in it. */
const having = (pattern: RegExp) => files.filter(({ text }) => pattern.test(text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ""))).map(({ name }) => name);

it("only lan-print.ts sends files to a printer and starts prints", () => {
	assert.deepEqual(having(/\b(?:startPrint|sendFile)\b(?=.*from "\.\.?\/(?:src\/)?printers\.ts")/), ["src/lan-print.ts"]);
	assert.deepEqual(having(/\bstartPrint\b/), ["src/lan-print.ts", "src/printers.ts"]);
	assert.deepEqual(having(/project_file/), ["src/lan.ts"]);
	assert.deepEqual(having(/\bclaimJob\b/), ["src/lan-print.ts", "src/library.ts"]);
	assert.deepEqual(having(/import \* as/), []);
});
it("only printers.ts opens a printer and reads the access codes", () => {
	assert.deepEqual(having(/\bPrinterLink\b/), ["src/lan.ts", "src/printers.ts"]);
	assert.deepEqual(having(/"printers\.json"/), ["src/printers.ts"]);
	assert.deepEqual(having(/\b(?:addPrinter|forgetPrinter|savedPrinters|findPrinter)\b/), ["src/printers.ts", "scripts/connect.ts"]);
});
it("only print-job.ts uses the approval key of Bambuddy", () => {
	assert.deepEqual(having(/BAMBUDDY_APPROVER_KEY/), ["src/print-job.ts", "scripts/connect.ts"]);
	assert.deepEqual(
		having(/\/start\b/).filter((name) => name !== "src/print-job.ts"),
		[],
	);
});

it("browser modules only load shared code from the studio, and the server never loads the UI", async () => {
	await init;
	const shared = new Set([
		"src/assembly.ts",
		"src/capabilities.ts",
		"src/fit-geometry.ts",
		"src/portable.ts",
		"src/presets.ts",
		"src/project.ts",
		"src/portal.css",
	]);
	for (const folder of ["web/src", "web/public", "src"]) {
		for (const file of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
			if (!/\.[cm]?[jt]s$/.test(file) || file.endsWith(".d.ts")) continue;
			const name = join(folder, file);
			const browser = folder !== "src" || shared.has(name);
			const source = readFileSync(name, "utf8");
			const [imports] = parse(file.endsWith(".ts") ? stripTypeScriptTypes(source) : source);
			for (const { n: specifier } of imports) {
				if (!specifier) continue; // import.meta or a computed engine URL
				const path = specifier.split("?")[0];
				const target = path.startsWith(".") ? join(dirname(name), path) : path;
				const edge = `${name} imports ${specifier}`;
				if (browser) {
					assert.ok(!isBuiltin(path), edge);
					if (path.startsWith(".")) assert.ok(target.startsWith("web/") || shared.has(target), edge);
				}
				if (folder === "src") assert.ok(!target.startsWith("web/"), edge);
			}
		}
	}
});

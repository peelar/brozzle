// Only a person starts a print. What can start one, or open a printer, stays in the files that are meant to.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { it } from "node:test";

const files = ["src", "scripts"].flatMap((folder) =>
	readdirSync(new URL(`../${folder}/`, import.meta.url)).filter((name) => name.endsWith(".ts")).map((name) => ({ name: `${folder}/${name}`, text: readFileSync(new URL(`../${folder}/${name}`, import.meta.url), "utf8") })),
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
	assert.deepEqual(having(/\/start\b/).filter((name) => name !== "src/print-job.ts"), []);
});

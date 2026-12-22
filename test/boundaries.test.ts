// Only a person starts a print. What can start one, or open a printer, stays in the files that are meant to.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { it } from "node:test";

const files = ["src", "scripts"].flatMap((folder) =>
	readdirSync(new URL(`../${folder}/`, import.meta.url), { recursive: true, encoding: "utf8" })
		.filter((name) => name.endsWith(".ts"))
		.toSorted()
		.map((name) => ({ name: `${folder}/${name}`, text: readFileSync(new URL(`../${folder}/${name}`, import.meta.url), "utf8") })),
);
/** The files whose code, comments aside, has this in it. */
const having = (pattern: RegExp) => files.filter(({ text }) => pattern.test(text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ""))).map(({ name }) => name);

it("only lan-print.ts sends files to a printer and starts prints", () => {
	assert.deepEqual(having(/\.(?:startPrint|sendFile)\(/), ["src/lan-print.ts"]);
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
it("the print watcher only looks: a person's tap on its alert pauses, not the watcher", () => {
	const watcher = files.find(({ name }) => name === "src/watcher.ts")!.text;
	const imports = (text: string) => [...text.matchAll(/^import .* from "\.\/(.*)\.ts";$/gm)].map(([, module]) => module).toSorted();
	const names = (text: string, module: string) => new RegExp(`^import \\{ (.*) \\} from "\\./${module}\\.ts";$`, "m").exec(text)![1]!.split(", ").toSorted();
	assert.deepEqual(imports(watcher), ["alerts", "print-lifecycle", "printers"]);
	assert.deepEqual(names(watcher, "printers"), ["ownPrinters", "photo"]);
	assert.deepEqual(names(watcher, "alerts"), ["raise", "type Problem"]);
	assert.deepEqual(names(watcher, "print-lifecycle"), ["currentPrint"]);
	// The print lifecycle only reads what the printers say.
	const lifecycle = files.find(({ name }) => name === "src/print-lifecycle.ts")!.text;
	assert.deepEqual(names(lifecycle, "printers"), ["onPrintersChanged", "ownPrinters", "type Known", "wasCancelled"]);
	assert.deepEqual(having(/\breach\(/), ["src/alerts.ts", "src/lan-print.ts", "src/lan-tools.ts", "src/pauses.ts", "src/printer-setup.ts", "src/printers.ts"]);
	assert.deepEqual(having(/\.testControl\(/), ["src/printer-setup.ts", "src/printers.ts"]);
	assert.deepEqual(having(/\bcontrol\(/), ["src/lan-tools.ts", "src/lan.ts", "src/printers.ts"]);
});
it("nothing reads the Bambuddy keys an older setup saved: printers.ts only sees that they are there", () => {
	assert.deepEqual(having(/BAMBUDDY_(?:URL|KEY|APPROVER_KEY)|approverKey/), []);
	assert.deepEqual(having(/bambuddy\.json/), ["src/printers.ts"]);
	assert.doesNotMatch(files.find(({ name }) => name === "src/printers.ts")!.text, /readFileSync\(BAMBUDDY/);
});
it("only makerworld.ts uses the MakerWorld sign-in, which is for downloads alone", () => {
	assert.deepEqual(having(/makerworld\.json/), ["src/makerworld.ts"]);
});
it("the image's web build gets every module the browser shares with the studio", () => {
	const copied = /^COPY (src\/.*) \.\.\/src\/$/m.exec(readFileSync(new URL("../Dockerfile", import.meta.url), "utf8"))![1]!.split(" ");
	// The browser's shared modules are listed once, for the brozzle/boundaries lint rule.
	const shared = /const shared = new Set\(\[([^\]]*)\]/
		.exec(readFileSync(new URL("../scripts/lint-plugin.mjs", import.meta.url), "utf8"))![1]!
		.match(/src\/[\w.-]+/g)!;
	assert.ok(shared.length > 3);
	for (const file of shared) assert.ok(copied.includes(file), `Dockerfile doesn't copy ${file} for the web build`);
});

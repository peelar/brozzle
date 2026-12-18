// Only a person starts a print. What can start one, or open a printer, stays in the files that are meant to.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { it } from "node:test";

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
it("the print watcher only looks: a person's tap on its alert pauses, not the watcher", () => {
	const watcher = files.find(({ name }) => name === "src/watcher.ts")!.text;
	assert.deepEqual([...watcher.matchAll(/^import .* from "\.\/(.*)\.ts";$/gm)].map(([, module]) => module).toSorted(), ["alerts", "printers"]);
	assert.deepEqual(/^import \{ (.*) \} from "\.\/printers\.ts";$/m.exec(watcher)![1]!.split(", ").toSorted(), ["ownPrinters", "photo"]);
	assert.deepEqual(/^import \{ (.*) \} from "\.\/alerts\.ts";$/m.exec(watcher)![1]!.split(", ").toSorted(), ["raise", "type Problem"]);
	assert.deepEqual(having(/\bcontrol\(/), ["src/alerts.ts", "src/lan-tools.ts", "src/lan.ts", "src/pauses.ts", "src/printers.ts"]);
});
it("only print-job.ts uses the approval key of Bambuddy", () => {
	assert.deepEqual(having(/BAMBUDDY_APPROVER_KEY/), ["src/print-job.ts", "scripts/connect.ts"]);
	assert.deepEqual(having(/\bACCESS_FILE\b|bambuddy\.json/), ["src/print-job.ts", "scripts/connect.ts"]);
	assert.deepEqual(
		having(/\/start\b/).filter((name) => name !== "src/print-job.ts"),
		[],
	);
});
it("only makerworld.ts uses the MakerWorld sign-in, which is for downloads alone", () => {
	assert.deepEqual(having(/makerworld\.json/), ["src/makerworld.ts"]);
});
it("the agent's Bambuddy tools can't start a print, change a queued job, or move or heat the printer", () => {
	const tools = [.../const MCP_TOOLS = \[([^\]]*)\]/.exec(readFileSync(new URL("../src/tools.ts", import.meta.url), "utf8"))![1]!.matchAll(/"(\w+)"/g)].map(
		([, name]) => name,
	);
	assert.ok(tools.includes("add_to_queue"));
	assert.deepEqual(
		tools.filter((name) => /start|reprint|update_queue|move_(?!files)|home|jog|axis|temperature|heat|fan|gcode/.test(name!)),
		[],
	);
});
it("the image's web build gets every module the browser shares with the studio", () => {
	const copied = /^COPY (src\/.*) \.\.\/src\/$/m.exec(readFileSync(new URL("../Dockerfile", import.meta.url), "utf8"))![1]!.split(" ");
	// The browser's shared modules are listed once, for the brozzle/boundaries lint rule.
	const shared = /const shared = new Set\(\[([^\]]*)\]/
		.exec(readFileSync(new URL("../scripts/oxlint-plugin.mjs", import.meta.url), "utf8"))![1]!
		.match(/src\/[\w.-]+/g)!;
	assert.ok(shared.length > 3);
	for (const file of shared) assert.ok(copied.includes(file), `Dockerfile doesn't copy ${file} for the web build`);
});

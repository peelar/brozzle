// Compares Brozzle with Claude Code by itself on the same design briefs. It spends real Claude usage, so it never runs in CI. See docs/development.md.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { PRINTER } from "../../src/presets.ts";
import { PROFILES } from "../../src/project.ts";
import { slice } from "../../src/slicer.ts";
import { type Attempt, attempt, type Side, SIDES } from "./agents.ts";
import { picture } from "./picture.ts";
import { createSolid, readStl } from "./solid.ts";
import { type Check, grade, type Task, TASKS } from "./tasks.ts";

/** The brief is kept, since a task can change after a run. */
type Run = Attempt & { task: string; brief: string; side: Side; trial: number };
type Graded = Run & { checks: Check[]; usable: boolean; print?: { minutes: number; grams: number } };

const { values: options } = parseArgs({
	options: {
		task: { type: "string", multiple: true },
		side: { type: "string", multiple: true },
		trials: { type: "string", default: "1" },
		model: { type: "string", default: "sonnet" },
		effort: { type: "string" },
		jobs: { type: "string", default: "4" },
		minutes: { type: "string", default: "20" },
		grade: { type: "string" },
		help: { type: "boolean" },
	},
});
/** As in the studio, where Haiku has no effort to choose. */
const effort = options.effort ?? (options.model === "haiku" ? "off" : "medium");
const number = (name: "trials" | "jobs" | "minutes") => {
	const value = Number(options[name]);
	if (!Number.isInteger(value) || value < 1) throw new Error(`--${name} takes a whole number from 1.`);
	return value;
};
function pick<T extends string>(name: string, wanted: string[] | undefined, all: readonly T[]): T[] {
	const unknown = wanted?.filter((id) => !all.some((one) => one === id)) ?? [];
	if (unknown.length) throw new Error(`There is no ${name} ${unknown.join(", ")}. Choose from ${all.join(", ")}.`);
	return all.filter((id) => !wanted || wanted.includes(id));
}

const claudeVersion = () => execFileSync("claude", ["--version"], { encoding: "utf8" }).trim();

async function design(output: string): Promise<void> {
	const claude = execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
	execFileSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"], { stdio: "ignore" });
	const tasks = pick(
		"task",
		options.task,
		TASKS.map(({ id }) => id),
	);
	const sides = pick("side", options.side, SIDES);
	const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
	const about = {
		at: new Date().toISOString(),
		model: options.model,
		effort,
		claude: claudeVersion(),
		brozzle: git("rev-parse", "--short", "HEAD") + (git("status", "--porcelain", "src") ? " with changes" : ""),
	};
	mkdirSync(output, { recursive: true });
	writeFileSync(join(output, "about.json"), JSON.stringify(about, null, "\t"));
	const cache = mkdtempSync(join(tmpdir(), "design-cache-"));
	// Both sides of a task start together, so that a busy moment slows both.
	const waiting = Array.from({ length: number("trials") }, (_, n) => tasks.flatMap((task) => sides.map((side) => ({ task, side, trial: n + 1 })))).flat();
	const total = waiting.length;
	console.log(`${total} designs with ${about.claude}, ${about.model} at ${about.effort} effort. Results: ${output}`);
	let done = 0;
	async function work() {
		for (let next = waiting.shift(); next; next = waiting.shift()) {
			const { task, side, trial } = next;
			const folder = join(output, `${task}-${side}-${trial}`);
			const { brief } = TASKS.find(({ id }) => id === task)!;
			const made = await attempt(side, brief, folder, { claude, model: options.model, effort, minutes: number("minutes"), cache });
			writeFileSync(join(folder, "run.json"), JSON.stringify({ task, brief, side, trial, ...made } satisfies Run, null, "\t"));
			console.log(`${++done}/${total} ${task}, ${side}: ${made.problem ?? "saved a part"} ${made.seconds} s, $${made.dollars.toFixed(2)}`);
		}
	}
	try {
		await Promise.all(Array.from({ length: number("jobs") }, work));
	} finally {
		rmSync(cache, { recursive: true, force: true, maxRetries: 5 });
	}
}

/** The slicer has the last word on whether it prints. Without one installed, neither side has this check. */
async function sliced(stl: Buffer, task: Task, hasSlicer: boolean): Promise<{ check?: Check; print?: Graded["print"] }> {
	if (!hasSlicer) return {};
	const name = "slices";
	try {
		const settings = { enable_support: "0" };
		const { facts } = await slice(binary(stl), task.id, {
			printer: PRINTER,
			filament: PROFILES[PRINTER]!.filaments.PLA!,
			mode: "standard",
			plate: "Textured PEI Plate",
			settings,
		});
		return { check: { name, passed: true }, print: { minutes: facts.minutes, grams: facts.grams } };
	} catch (error) {
		return { check: { name, passed: false, detail: error instanceof Error ? error.message : String(error) } };
	}
}
/** The slicer takes only binary files. */
function binary(stl: Buffer): Buffer {
	const corners = readStl(stl);
	const file = Buffer.alloc(84 + (corners.length / 9) * 50);
	file.writeUInt32LE(corners.length / 9, 80);
	for (const [n, value] of corners.entries()) file.writeFloatLE(value, 84 + Math.floor(n / 9) * 50 + 12 + (n % 9) * 4);
	return file;
}

async function gradeRun(folder: string, hasSlicer: boolean): Promise<Graded> {
	const run = JSON.parse(readFileSync(join(folder, "run.json"), "utf8")) as Run;
	const task = TASKS.find(({ id }) => id === run.task);
	if (!task) throw new Error(`${folder} is of a task that is gone.`);
	if (!existsSync(join(folder, "part.stl"))) return { ...run, checks: [], usable: false };
	const stl = readFileSync(join(folder, "part.stl"));
	try {
		const corners = readStl(stl);
		for (const [n, turn] of [-35, 145].entries()) writeFileSync(join(folder, `view-${n + 1}.png`), picture(createSolid(corners), turn));
		const { check, print } = await sliced(stl, task, hasSlicer);
		const checks = [...grade(task, corners), ...(check ? [check] : [])];
		return { ...run, checks, usable: checks.every(({ passed }) => passed), ...(print && { print }) };
	} catch (error) {
		return { ...run, problem: error instanceof Error ? error.message : String(error), checks: [], usable: false };
	}
}

const escape = (text: string) => text.replace(/[<>&"]/g, (char) => `&#${char.charCodeAt(0)};`);
const passedOf = ({ checks }: Graded) => checks.filter(({ passed }) => passed).length;
const middle = (values: number[]) => {
	const sorted = values.toSorted((a, b) => a - b);
	return sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.ceil((sorted.length - 1) / 2)]!) / 2 : 0;
};
const duration = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;
function summary(runs: Graded[]) {
	return {
		"parts that do all of it": `${runs.filter(({ usable }) => usable).length} of ${runs.length}`,
		"checks passed": `${Math.round((100 * runs.reduce((sum, run) => sum + (run.checks.length ? passedOf(run) / run.checks.length : 0), 0)) / runs.length)}%`,
		"median time": duration(middle(runs.map(({ seconds }) => seconds))),
		"median cost": `$${middle(runs.map(({ dollars }) => dollars)).toFixed(2)}`,
	};
}

function page(runs: Graded[], about: Record<string, string>): string {
	const sides = SIDES.filter((side) => runs.some((run) => run.side === side));
	const totals = sides.map((side) => [side, summary(runs.filter((run) => run.side === side))] as const);
	const card = (run: Graded) => {
		const folder = `${run.task}-${run.side}-${run.trial}`;
		const views = run.checks.length ? [1, 2].map((n) => `<img src="${folder}/view-${n}.png" alt="">`).join("") : "";
		const print = run.print ? ` · prints in ${duration(run.print.minutes * 60).replace(/:00$/, "")} min, ${run.print.grams.toFixed(0)} g` : "";
		const checks = run.checks
			.map(({ name, passed, detail }) => `<li class="${passed ? "yes" : "no"}">${escape(name)}${detail ? ` <small>${escape(detail)}</small>` : ""}</li>`)
			.join("");
		return `<td><p><b>${passedOf(run)} of ${run.checks.length} checks</b> · ${duration(run.seconds)} · $${run.dollars.toFixed(2)}${print}</p>${views}${run.problem ? `<p class="no">${escape(run.problem)}</p>` : ""}<ul>${checks}</ul></td>`;
	};
	const rows = TASKS.flatMap(({ id }) => {
		const own = runs.filter(({ task }) => task === id);
		return [...new Set(own.map(({ trial }) => trial))].map((trial) => {
			const cells = sides.map((side) => own.find((run) => run.side === side && run.trial === trial)).map((run) => (run ? card(run) : "<td></td>"));
			return `<tr><th colspan="${sides.length}"><h2>${id}${trial > 1 ? ` · trial ${trial}` : ""}</h2><details><summary>Brief</summary><pre>${escape(own[0]!.brief)}</pre></details></th></tr><tr>${cells.join("")}</tr>`;
		});
	});
	return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Design eval</title>
<style>body{font:15px/1.5 system-ui;max-width:1200px;margin:2rem auto;padding:0 1rem;color:#222}table{width:100%;border-collapse:collapse;table-layout:fixed}td,th{vertical-align:top;text-align:left;padding:.5rem}img{width:50%}ul{list-style:none;padding:0}.yes::before{content:"✓ ";color:#18794e}.no::before{content:"✗ ";color:#c62a2f}li.no{font-weight:600}small{font-weight:400;color:#666}pre{white-space:pre-wrap;font:inherit;font-weight:400}.totals td,.totals th{border-bottom:1px solid #ddd}</style>
<h1>Design eval</h1><p>${Object.entries(about)
		.map(([name, value]) => `${name}: ${escape(value)}`)
		.join(" · ")}</p>
<table class="totals"><tr><th></th>${totals.map(([side]) => `<th>${side}</th>`).join("")}</tr>${Object.keys(totals[0]![1])
		.map((name) => `<tr><th>${name}</th>${totals.map(([, values]) => `<td>${values[name as keyof typeof values]}</td>`).join("")}</tr>`)
		.join("")}</table>
<table>${rows.join("")}</table></html>`;
}

async function report(output: string): Promise<void> {
	const hasSlicer = existsSync(join(process.env.ENGINES_DIR ?? "engines", "slicer"));
	if (!hasSlicer) console.log("No slicer in ENGINES_DIR, so nothing is sliced.");
	const folders = readdirSync(output, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(output, entry.name, "run.json")));
	const runs = await Promise.all(folders.map(({ name }) => gradeRun(join(output, name), hasSlicer)));
	if (!runs.length) throw new Error(`There are no designs in ${output}.`);
	writeFileSync(join(output, "results.json"), JSON.stringify(runs, null, "\t"));
	writeFileSync(join(output, "report.html"), page(runs, JSON.parse(readFileSync(join(output, "about.json"), "utf8")) as Record<string, string>));
	for (const { id } of TASKS)
		for (const run of runs.filter(({ task }) => task === id)) {
			const failed = run.checks.filter(({ passed }) => !passed).map(({ name, detail }) => name + (detail ? ` (${detail})` : ""));
			console.log(
				`${id} ${run.trial}, ${run.side}: ${run.checks.length ? `${passedOf(run)} of ${run.checks.length}` : run.problem}${failed.length ? `. Failed: ${failed.join("; ")}` : ""}`,
			);
		}
	console.table(
		Object.fromEntries(SIDES.flatMap((side) => (runs.some((run) => run.side === side) ? [[side, summary(runs.filter((run) => run.side === side))]] : []))),
	);
	console.log(`Pictures and every check: ${join(output, "report.html")}`);
}

if (options.help) {
	console.log(`bun run eval [--task <id>]… [--side ${SIDES.join("|")}] [--trials 1] [--model sonnet] [--effort medium] [--jobs 4] [--minutes 20]
bun run eval --grade <results folder>   grades saved parts again, without using Claude
Tasks: ${TASKS.map(({ id }) => id).join(", ")}`);
} else {
	const output = resolve(options.grade ?? join("eval-results", new Date().toISOString().slice(0, 19).replaceAll(":", "-")));
	if (!options.grade) await design(output);
	await report(output);
}

// Builds the CAD engine that runs without SolidCraft's window, and installs it into engines/cad. It takes about a quarter
// of an hour, 4 GB of disk, rustup and git. The source is fetched at the commit in src/engines.json.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import pins from "../src/engines.json" with { type: "json" };
import { install, keep } from "./install.ts";

const CRATE = resolve(import.meta.dirname, "../cad");
const SOURCE = join(CRATE, ".solidcraft");
const TARGET = process.env.CARGO_TARGET_DIR ?? join(CRATE, "target");
const { repository, commit, rust, wasmBindgen } = pins.cad.build;

const run = (command: string, args: string[], cwd = CRATE) =>
	void execFileSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: TARGET } });

async function fetchSource(): Promise<void> {
	if (!existsSync(SOURCE)) {
		await mkdir(SOURCE);
		run("git", ["init", "--quiet"], SOURCE);
		run("git", ["fetch", "--depth", "1", repository, commit], SOURCE);
		run("git", ["checkout", "--quiet", "FETCH_HEAD"], SOURCE);
	}
	const found = execFileSync("git", ["rev-parse", "HEAD"], { cwd: SOURCE, encoding: "utf8" }).trim();
	if (found !== commit) throw new Error(`${SOURCE} is at ${found}, not at ${commit}. Delete it to fetch it again.`);
}

/** Its version must be the one in Cargo.toml. */
function bindgen(): string {
	if (process.env.WASM_BINDGEN) return process.env.WASM_BINDGEN;
	const root = join(TARGET, "tools");
	run("cargo", [`+${rust}`, "install", "wasm-bindgen-cli", "--version", wasmBindgen, "--locked", "--root", root]);
	return join(root, "bin/wasm-bindgen");
}

await install("cad", pins.cad, async (folder) => {
	await fetchSource();
	run("rustup", ["toolchain", "install", rust, "--profile", "minimal", "--target", "wasm32-unknown-unknown"]);
	run("cargo", [`+${rust}`, "build", "--release", "--locked", "--target", "wasm32-unknown-unknown"]);
	const out = join(TARGET, "web");
	// No wasm-opt: `-Oz` didn't finish within 30 minutes.
	run(bindgen(), ["--target", "web", "--no-typescript", "--out-dir", out, join(TARGET, "wasm32-unknown-unknown/release/brozzle_cad.wasm")]);
	for (const name of ["brozzle_cad.js", "brozzle_cad_bg.wasm"]) await keep(folder, name, await readFile(join(out, name)));
	for (const name of ["LICENSE-APACHE", "LICENSE-MIT", "NOTICE", "THIRD-PARTY-LICENSES.txt"]) await keep(folder, name, await readFile(join(SOURCE, name)));
});

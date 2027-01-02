import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const [base = git("rev-parse", "origin/main"), tip = git("rev-parse", "HEAD")] = process.argv.slice(2);
const stamp = git("rev-parse", "--git-path", "brozzle-checked-push");
const range = `${base} ${tip}`;

function checkCheckout() {
	if (git("rev-parse", "HEAD") !== tip || git("status", "--porcelain")) {
		console.error("Check out the commit being pushed and commit or stash outstanding changes before checking it.");
		process.exit(1);
	}
}

function run(command) {
	console.log(command);
	const [program, ...args] = command.split(" ");
	const result = spawnSync(program, args, { stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) process.exit(result.status ?? 1);
}

checkCheckout();
if (existsSync(stamp) && readFileSync(stamp, "utf8") === range) process.exit(0);

// A new remote branch has no baseline. Include both paths when a file moved between packages.
const firstPush = /^0+$/.test(base);
const paths = firstPush ? git("ls-files", "-z") : git("diff", "--no-renames", "--name-only", "-z", base, tip);
const files = paths.split("\0").filter(Boolean);
const changed = (pattern) => files.some((path) => !path.endsWith(".md") && pattern.test(path));

if (files.every((path) => path.endsWith(".md"))) {
	if (files.length) run("bun test test/docs.test.ts");
} else {
	run("bun run check");
	if (changed(/^(\.github\/workflows\/|scripts\/release|test\/release\.test\.mjs)/)) run("node --test test/release.test.mjs");

	// Bun records the Mac app's version in the lockfile even when every dependency stayed the same.
	const lockChanged = changed(/^bun\.lock$/) && (firstPush || git("diff", '-I^[[:space:]]*"version": "[0-9.]*",$', base, tip, "--", "bun.lock") !== "");
	// Changing how checks run doesn't change a dependency or any of the built apps.
	const manifestChanged = changed(/^package\.json$/) && (firstPush || git("diff", '-I^[[:space:]]*"check(:[^"]*)?": ', base, tip, "--", "package.json") !== "");
	const dependencies = manifestChanged || lockChanged;
	const studio = dependencies || changed(/^(src\/|scripts\/(engines|install)\.ts|claude-desktop\/)/);
	const web = dependencies || changed(/^(web\/(?!test\/desktop\/)|cad\/)/);
	const desktop = dependencies || changed(/^(desktop\/|web\/test\/desktop\/)/);
	const endToEnd = studio || web || changed(/^test\/(.*\.e2e\.mjs|fixtures\/|access\.ts|driver\.ts|printer\.ts|studio\.ts|workspace-server\.ts)/);

	if (dependencies || changed(/^(site|infra|cad)\//)) run("bun run --cwd infra test");
	if (studio || changed(/^test\/.*\.ts$/)) run("bun run test");
	if (endToEnd || (desktop && process.platform === "darwin")) run("bun run --cwd web build");
	if (endToEnd) run("bun run test:e2e");
	if (desktop) run(process.platform === "darwin" ? "bun run --cwd desktop test" : "node --test desktop/update.test.mjs");
}

checkCheckout();
writeFileSync(stamp, range);

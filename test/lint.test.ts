import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

test("the root lint command catches shortcuts across packages and allows browser-safe types", async (t) => {
	const cwd = await mkdtemp(join(tmpdir(), "brozzle-lint-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	await symlink(resolve("node_modules"), join(cwd, "node_modules"), "dir");
	await writeFile(join(cwd, ".gitignore"), "node_modules\n");
	for (const dir of ["src", "test", "scripts", "desktop", "infra", "web/src"]) await mkdir(join(cwd, dir), { recursive: true });
	for (const file of ["package.json", ".oxlintrc.json", "scripts/lint-plugin.mjs", "scripts/check-directives.mjs"]) await copyFile(file, join(cwd, file));
	const fixtures = {
		"src/job.ts": "Promise.resolve(1);",
		"src/portable.ts": 'import "node:fs";',
		"desktop/main.js": 'eval("1");',
		"infra/worker.ts": "export type Bad = any;",
		"scripts/setup.ts": "// @ts-ignore\nexport const n: number = false;",
		"test/job.test.ts": 'test.only("job", () => {});',
		"web/src/bad.ts": 'import "../../src/job.ts"; document.createElement("button"); Effect.runFork(action);',
		// Three in a row, in any disguise: as they are, from a helper, beside a group, and in a group of its own.
		"web/src/crowd.ts": `
			const press = (label, look = "button") => h.button.class(look).children(label);
			export const three = h.footer.children(h.a.class("button primary"), open && h.a.class("button"), h.button.class("text-button danger"));
			export const helped = h.div.children(press("A"), press("B"), press("C"));
			export const beside = h.section.children(Actions(h, press("A"), press("B")), h.button.class("text-button"));
			export const own = h.div.class("actions").children(press("A"));`,
		"web/src/calm.ts": `
			const press = (label, look = "button") => h.button.class(look).children(label);
			export const two = Actions(h, saved ? press("A") : press("B"), press("C", "text-button"));
			export const apart = h.section.children(Actions(h, press("A"), press("B")), h.p("Or"), press("C"));
			export const choices = h.div.children(all.map((one) => press(one)));`,
		"web/src/good.ts": 'export type { Job } from "../../src/job.ts"; import "../../src/portable.ts";',
	};
	for (const [file, source] of Object.entries(fixtures)) await writeFile(join(cwd, file), source);
	const result = spawnSync("bun", ["run", "--silent", "lint", "--", "-f", "json"], { cwd, encoding: "utf8" });
	assert.ifError(result.error);
	assert.equal(result.status, 1, result.stderr);
	const { diagnostics } = JSON.parse(result.stdout) as { diagnostics: { filename: string; code: string }[] };
	const rules = (file: string) =>
		diagnostics
			.filter((d) => d.filename === file)
			.map((d) => d.code)
			.sort();
	assert.deepEqual(rules("src/job.ts"), ["typescript(no-floating-promises)"]);
	assert.deepEqual(rules("src/portable.ts"), ["brozzle(boundaries)"]);
	assert.deepEqual(rules("desktop/main.js"), ["eslint(no-eval)"]);
	assert.deepEqual(rules("infra/worker.ts"), ["typescript(no-explicit-any)"]);
	assert.deepEqual(rules("scripts/setup.ts"), ["typescript(ban-ts-comment)"]);
	assert.deepEqual(rules("test/job.test.ts"), ["brozzle(boundaries)"]);
	assert.deepEqual(rules("web/src/bad.ts"), ["brozzle(boundaries)", "brozzle(effect-ui)", "brozzle(effect-ui)"]);
	assert.deepEqual(rules("web/src/crowd.ts"), Array(4).fill("brozzle(button-groups)"));
	assert.deepEqual(rules("web/src/calm.ts"), []);
	assert.deepEqual(rules("web/src/good.ts"), []);
	await writeFile(join(cwd, "scripts/escape.js"), "/* " + "bun-lint-disable */\ndebugger;");
	const disabled = spawnSync("bun", ["run", "--silent", "lint"], { cwd, encoding: "utf8" });
	assert.equal(disabled.status, 1);
	assert.match(disabled.stderr, /escape.js:1: Fix the violation/);
});

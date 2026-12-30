import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, mock, test } from "node:test";
import type { Project } from "../src/api.ts";

const data = await mkdtemp(join(tmpdir(), "brozzle-deleted-"));
process.env.DATA_DIR = data;
after(() => rm(data, { recursive: true, force: true }));
const { deleteProject, listDeleted, ProjectsDoc, removeDesign, restoreDeleted, tidyDeleted } = await import("../src/projects.ts");

type Doc = Parameters<typeof listDeleted>[0];
type Commit = Parameters<typeof tidyDeleted>[0];
let doc: Doc;
/** Set to stop as a studio that is killed right after a commit would. */
let dies = false;
const commit = (async (change: (tx: object) => Promise<unknown>) => {
	const result = await change({ doc: async (one: unknown) => (one === ProjectsDoc ? doc : { chats: {} }) });
	if (dies) throw new Error("killed");
	return result;
}) as Commit;

const link = (design: string) => ({ design, version: 0, follows: true, requirement: "" });
const make = (id: string, designs: string[]): Project => ({
	id,
	revision: 1,
	name: id,
	brief: "For a desk",
	chats: ["7"],
	designs: designs.map(link),
	parts: [],
});
const DAY = 86_400_000;
const files = (design: string) => readdir(join(data, "designs", design)).then((names) => names.sort());

beforeEach(async () => {
	mock.timers.reset();
	dies = false;
	for (const folder of ["designs", "deleted"]) await rm(join(data, folder), { recursive: true, force: true });
	for (const id of ["pad", "caps"])
		for (const version of ["v1", "v2"]) {
			await mkdir(join(data, "designs", id, version), { recursive: true });
			await writeFile(join(data, "designs", id, version, "model.stl"), `${id} ${version}`);
			await writeFile(join(data, "designs", id, "design.json"), JSON.stringify({ name: id, kind: "one-off", current: 1, tip: 2 }));
		}
	doc = { projects: [make("six", ["pad", "caps"])] };
});

test("a delete or a restore that the studio's stop cut short can still be restored whole", async () => {
	const before = structuredClone(doc.projects);
	dies = true;
	await assert.rejects(deleteProject(commit, { id: "six", revision: 1, designs: true }), /killed/);
	assert.deepEqual(await files("pad"), ["design.json", "v1", "v2"]);
	dies = false;
	await tidyDeleted(commit);
	assert.deepEqual([await files("pad"), await files("caps")], [[], []]);

	// As when it stopped after the first design was back.
	const [kept] = listDeleted(doc);
	await rename(join(data, "deleted", kept!.id, "pad"), join(data, "designs", "pad"));
	await tidyDeleted(commit);
	assert.deepEqual(await files("pad"), []);
	await restoreDeleted(commit, { id: kept!.id });
	assert.deepEqual(doc.projects, before);
	assert.equal(await readFile(join(data, "designs", "caps", "v2", "model.stl"), "utf8"), "caps v2");
	assert.deepEqual([listDeleted(doc), await readdir(join(data, "deleted"))], [[], []]);
	await assert.rejects(restoreDeleted(commit, { id: kept!.id }), /no longer/);
});

test("what was deleted goes for good after 30 days, and nothing else does", async () => {
	mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T10:00:00Z") });
	await removeDesign(commit, "pad");
	mock.timers.tick(DAY);
	await deleteProject(commit, { id: "six", revision: 2, designs: true });
	const [project, design] = listDeleted(doc);
	assert.equal(design!.until, "2026-12-31T10:00:00.000Z");
	mock.timers.tick(29 * DAY - 1);
	await tidyDeleted(commit);
	assert.ok(existsSync(join(data, "deleted", design!.id, "pad", "v2", "model.stl")));
	mock.timers.tick(1);
	await assert.rejects(restoreDeleted(commit, { id: design!.id }), /no longer/);
	await tidyDeleted(commit);
	assert.deepEqual(await readdir(join(data, "deleted")), [project!.id]);
	await restoreDeleted(commit, { id: project!.id });
	assert.deepEqual(
		doc.projects.map(({ id, designs }) => [id, designs.map((one) => one.design)]),
		[["six", ["caps"]]],
	);
	// Its id stays taken, for the prints that name it.
	assert.deepEqual(await files("pad"), []);
});

test("a design whose project is gone too comes back in one of its own, and the project later without it", async () => {
	await removeDesign(commit, "pad");
	await deleteProject(commit, { id: "six", revision: 2, designs: true });
	const [project, design] = listDeleted(doc);
	await restoreDeleted(commit, { id: design!.id });
	assert.deepEqual(
		doc.projects.map(({ name, designs }) => [name, designs.map((one) => one.design)]),
		[["pad", ["pad"]]],
	);
	await restoreDeleted(commit, { id: project!.id });
	assert.deepEqual(
		doc.projects.map(({ name, designs }) => [name, designs.map((one) => one.design)]),
		[
			["six", ["caps"]],
			["pad", ["pad"]],
		],
	);
});

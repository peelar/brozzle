import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Project } from "../src/api.ts";
import { stlCorners } from "../src/project.ts";
import { access, register, signInOwner } from "./access.ts";
import { createStudio } from "./driver.ts";

const part = {
	id: "board",
	name: "Controller",
	variant: "Rev 2",
	quantity: 1,
	owned: false,
	source: "Measured",
	url: "https://example.org/board",
	links: ["https://example.org/other"],
	cost: "8 EUR",
	reference: { x: 2, y: 1, z: 3, width: 30, depth: 20, height: 1.6, holes: [{ x: 4, y: 4, diameter: 3 }] },
};
const project: Project = { id: "", revision: 0, name: "Display", chats: [], designs: [], parts: [part] };
const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;

test("project links stay within one workspace and concurrent edits never overwrite one another", { timeout: 60000, skip: !hasCad }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-projects-"));
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { PATH: process.env.PATH, SOLIDCRAFT: process.env.SOLIDCRAFT, PORT: "0", BROZZLE_DESKTOP: "1", DATA_DIR: data, OPEN_REGISTRATION: "1" },
	});
	t.after(async () => {
		const exit = once(server, "exit");
		server.kill();
		await exit;
		await rm(data, { recursive: true, force: true });
	});
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const a = await signInOwner(server, origin);
	const b = await register(origin, "");
	const list = async (cookie: string): Promise<Project[]> => (await fetch(origin + "/api/projects", { headers: { cookie } })).json();
	const save = (body: object, cookie = a.cookie) => access(origin, "/api/projects", body, cookie);
	const remove = ({ id, revision }: Project) => access(origin, "/api/projects/delete", { id, revision }, a.cookie);
	assert.equal((await save(project, "")).status, 401);
	for (const url of ["javascript:alert(1)", "//example.org", "https://name:password@example.org", "file:///etc/hosts"])
		assert.equal((await save({ ...project, parts: [{ ...part, url }] })).status, 400);
	for (const invalid of [
		{ parts: [{ ...part, links: ["javascript:alert(1)"] }] },
		{ parts: [{ ...part, links: Array.from({ length: 6 }, (_, i) => "https://example.org/" + i) }] },
		{ parts: [{ ...part, cost: "x".repeat(61) }] },
		{ name: " " },
		{ chats: ["12345678"] },
		{ parts: [part, part] },
		{ parts: [{ ...part, quantity: 0 }] },
		{ parts: [{ ...part, reference: { ...part.reference, width: 3 } }] },
		{ parts: [{ ...part, reference: { ...part.reference, holes: [...part.reference.holes, ...part.reference.holes] } }] },
		{ designs: [{ design: "../workspace", version: 1, requirement: "" }] },
		{ designs: [{ design: "unavailable", version: 1, requirement: "" }] },
	])
		assert.equal((await save({ ...project, ...invalid })).status, 400);
	const upload = async (name: string, file: Blob) => {
		const body = new FormData();
		body.append("file", file, name);
		return fetch(origin + "/api/projects/reference", { method: "POST", headers: { origin, cookie: a.cookie }, body });
	};
	const fixture = new Blob([await readFile(new URL("../web/verify/fixtures/block.step", import.meta.url))]);
	assert.equal((await upload("block.stl", fixture)).status, 400);
	const broken = await upload("broken.step", new Blob(["ISO-10303-21;"]));
	assert.equal(broken.status, 400);
	assert.ok(!(await broken.text()).includes(data));
	const info = await (await upload("block.step", fixture)).json();
	assert.deepEqual([info.width, info.depth, info.height], [30, 20, 10]);
	assert.deepEqual(await (await upload("board.STP", fixture)).json(), info);
	const mesh = (cookie: string) => fetch(origin + "/api/projects/reference/" + info.mesh + ".stl", { headers: { cookie } });
	assert.equal((await mesh(b.cookie)).status, 404);
	const bytes = new Uint8Array(await (await mesh(a.cookie)).arrayBuffer());
	assert.equal(createHash("sha256").update(bytes).digest("hex"), info.mesh);
	const vertices = stlCorners(bytes);
	for (let i = 0; i < 3; i++) assert.equal(Math.min(...vertices.filter((_, n) => n % 3 === i)), 0);
	const imported = (width = info.width) => ({ ...project, parts: [{ ...part, reference: { ...part.reference, ...info, width } }] });
	assert.equal((await save(imported(), b.cookie)).status, 400);
	assert.equal((await save(imported(25))).status, 400);
	assert.deepEqual(await (await fetch(origin + "/api/designs", { headers: { cookie: a.cookie } })).json(), []);
	const first: Project = await (await save(imported())).json();
	assert.equal(first.revision, 1);
	assert.ok(first.id);
	assert.deepEqual(await list(b.cookie), []);
	assert.equal((await save({ ...first, parts: [] }, b.cookie)).status, 409);
	assert.deepEqual(await list(a.cookie), [first]);
	const responses = await Promise.all(["Case", "Screen"].map((name) => save({ ...first, name })));
	assert.deepEqual(
		responses.map((r) => r.status).sort((a, b) => a - b),
		[200, 409],
	);
	const second: Project = await responses.find((r) => r.ok)!.json();
	assert.equal(second.revision, 2);
	assert.equal((await remove(first)).status, 409);
	assert.deepEqual(await list(a.cookie), [second]);
	assert.ok((await remove(second)).ok);
	assert.deepEqual(await list(a.cookie), []);
	assert.equal((await save(second)).status, 409);
});

test("studio tools keep project links across restarts without making them defaults for other chats", { timeout: 30000, skip: !hasCad }, async (t) => {
	const { ask, open, kill, data } = createStudio();
	t.after(async () => {
		await kill();
		await rm(data, { recursive: true, force: true });
	});
	const start = () => open({ BAMBUDDY_KEY: "", BAMBUDDY_APPROVER_KEY: "" });
	const use = (tool: string, args: object) => ask<{ isError: boolean; text: string }>("use", { tool, args });
	await start();
	const chat = await ask<string>("chat");
	await ask("say", { text: "design box 20" });
	const designs = [{ design: "box", version: 1, requirement: "Room for the board" }];
	const created = await use("save_project", { ...project, chats: [chat], designs });
	assert.equal(created.isError, false, created.text);
	const saved: Project = JSON.parse(created.text);
	assert.deepEqual(saved.chats, [chat]);
	await kill();
	await start();
	const response = await use("list_projects", { id: saved.id });
	assert.deepEqual(JSON.parse(response.text), { chat, project: saved });
	assert.ok((await ask<{ agent: string }>("prompts")).agent.includes(saved.id));
	const pin = { id: saved.id, revision: 1, design: "box", version: 1 };
	const file = join(data, "designs", "box", "v1", "model.stl");
	const before = await readFile(file);
	const report = await use("check_assembly", pin);
	assert.equal(report.isError, false, report.text);
	const { checks, url } = JSON.parse(report.text);
	assert.equal(checks[0].status, "warning");
	assert.equal(url, "/projects/" + saved.id + "?view=assembly&pin=box.v1");
	assert.deepEqual(await readFile(file), before);
	const update = await use("save_project", { ...saved, name: "Housing" });
	assert.equal((await use("check_assembly", pin)).isError, true);
	assert.equal(JSON.parse(update.text).revision, 2);
	assert.equal((await use("save_project", saved)).isError, true);
	await ask("say", { chat: "other", text: "Hello" });
	assert.ok(!(await ask<{ agent: string }>("prompts")).agent.includes(saved.id));
});

test("pins the original and tested revisions and rejects mismatched tests", { skip: !hasCad }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-assembly-"));
	process.env.DATA_DIR = data;
	process.env.BAMBUDDY_KEY = "";
	t.after(() => rm(data, { recursive: true, force: true }));
	const { withCad, writeVersion } = await import("../src/designs.ts");
	const { command } = await import("../src/cad.ts");
	const { answerFit, createFit } = await import("../src/fit.ts");
	const { validateProject } = await import("../src/projects.ts");
	await withCad(async (client) => {
		await command(client, "parameters.change", { name: "opening", value: "12 mm" });
		await command(client, "solid.box", { length: 30, width: 2.4, height: 22 });
		await command(client, "solid.box", { corner: [5, -1, 5], length: "opening", width: 5, height: 8, operation: "cut" });
		await writeVersion(client, { design: null, name: "Case", kind: "product", note: "Rear opening" });
	});
	const original = { design: "case", version: 1, requirement: "Pass the plug" };
	const request = { ...original, parameter: "opening", widths: [12.2, 12.6, 13], height: 8, wall: 2.4 };
	const pending = await createFit(request);
	const { id } = await createFit(request);
	await answerFit({ id, choice: "B" });
	const revised = { ...original, version: 2, fit: id };
	const assembled = { ...project, designs: [{ ...original, fit: id }, revised] };
	assert.deepEqual(await validateProject(assembled), assembled);
	await assert.rejects(validateProject({ ...project, designs: [{ ...revised, fit: pending.id }] }), /fit test for this version/);
	await assert.rejects(validateProject({ ...project, designs: [revised, revised] }), /already/);
});

test(
	"deleting a design ends its links, waits for projects to let go of it, and never hands its id to a new design",
	{ timeout: 60000, skip: !hasCad },
	async (t) => {
		const data = await mkdtemp(join(tmpdir(), "brozzle-delete-"));
		const server = fork(new URL("../src/server.ts", import.meta.url), [], {
			env: { PATH: process.env.PATH, PORT: "0", BROZZLE_DESKTOP: "1", DATA_DIR: data, OPEN_REGISTRATION: "1" },
		});
		t.after(async () => {
			const exit = once(server, "exit");
			server.kill();
			await exit;
			await rm(data, { recursive: true, force: true });
		});
		const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
		const { cookie, workspace } = await signInOwner(server, origin);
		const designs = join(data, "workspaces", workspace, "designs");
		for (const number of [1, 2]) {
			await mkdir(join(designs, "hook", "v" + number), { recursive: true });
			await writeFile(
				join(designs, "hook", "v" + number, "version.json"),
				JSON.stringify({ number, note: "", createdAt: new Date().toISOString(), size: [1, 2, 3], libraryFileId: null }),
			);
		}
		await writeFile(join(designs, "hook", "design.json"), JSON.stringify({ name: "Hook", kind: "one-off" }));
		const listed = async () => (await (await fetch(origin + "/api/designs", { headers: { cookie } })).json()).map(({ id }: { id: string }) => id);
		const remove = () => access(origin, "/api/designs/delete", { design: "hook" }, cookie);
		assert.deepEqual(await listed(), ["hook"]);
		const { id: link } = await (await access(origin, "/links", { design: "hook", days: 0 }, cookie)).json();
		assert.equal((await fetch(origin + "/shared/" + link)).status, 200);
		const pinned: Project = await (
			await access(origin, "/api/projects", { ...project, parts: [], designs: [{ design: "hook", version: 2, requirement: "" }] }, cookie)
		).json();

		const refused = await remove();
		assert.equal(refused.status, 400);
		assert.match((await refused.json()).error, /Display/);
		assert.deepEqual(await listed(), ["hook"]);
		assert.ok((await access(origin, "/api/projects/delete", { id: pinned.id, revision: pinned.revision }, cookie)).ok);
		assert.ok((await remove()).ok);
		assert.deepEqual(await listed(), []);
		assert.equal((await fetch(origin + "/shared/" + link)).status, 404);
		assert.equal(
			(await access(origin, "/api/projects", { ...project, parts: [], designs: [{ design: "hook", version: 1, requirement: "" }] }, cookie)).status,
			400,
		);
		// A new design named Hook gets another id, so the old link can't show it.
		assert.deepEqual(await readdir(join(designs, "hook")), []);
		assert.ok((await remove()).ok);
	},
);

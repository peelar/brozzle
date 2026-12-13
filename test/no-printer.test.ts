// The studio without Bambuddy, and what the browser may do to designs. Needs solidcraft-cli, and no account.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { Design, Draft, Rebuilt, SaveRequest } from "../src/api.ts";

const PORT = 8131;
const URL_ = `http://localhost:${PORT}`;
const MAIN = new URL("../src/server.ts", import.meta.url).pathname;
const fixture = (name: string) => readFileSync(new URL(`../web/verify/fixtures/${name}`, import.meta.url));
const plate = JSON.parse(fixture("plate.json").toString());
const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
const { BAMBUDDY_KEY: _key, BAMBUDDY_APPROVER_KEY: _approver, ...env } = process.env;

async function post(path: string, body: object, origin = URL_) {
	const response = await fetch(`${URL_}/api/${path}`, { method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
	return { status: response.status, body: (await response.json()) as any };
}
const get = async <T>(path: string) => (await (await fetch(`${URL_}/api/${path}`)).json()) as T;
const save = (change: Partial<SaveRequest>): SaveRequest => ({
	request: crypto.randomUUID(),
	design: null,
	base: null,
	name: "Plate",
	kind: "one-off",
	note: "By hand",
	source: plate,
	...change,
});

it("one Bambuddy key without the other stops the start", () => {
	const { status, stderr } = spawnSync(process.execPath, [MAIN], { env: { ...env, BAMBUDDY_KEY: "x" }, encoding: "utf8" });
	assert.notEqual(status, 0);
	assert.match(stderr, /Set both BAMBUDDY_KEY and BAMBUDDY_APPROVER_KEY/);
});

describe("a studio without a printer", { skip: !hasCad && "solidcraft-cli is not installed" }, () => {
	let server: ChildProcess;
	let data: string;
	before(async () => {
		data = mkdtempSync(join(tmpdir(), "brozzle-"));
		server = spawn(process.execPath, [MAIN], { env: { ...env, DATA_DIR: data, PORT: String(PORT), ORIGIN: URL_ }, stdio: ["ignore", "pipe", "inherit"] });
		await new Promise<void>((resolve, reject) => {
			server.stdout!.on("data", (text) => String(text).includes("Listening") && resolve());
			server.once("exit", (code) => reject(new Error(`The studio exited with ${code}`)));
		});
	});
	after(async () => {
		const gone = new Promise((resolve) => server.once("exit", resolve));
		server.kill("SIGKILL");
		await gone;
		rmSync(data, { recursive: true });
	});

	it("says so, and has an empty board and no operator", async () => {
		assert.equal((await get<{ printer: boolean }>("health")).printer, false);
		assert.deepEqual(await get("board"), { planned: [], printing: [], done: [] });
		assert.equal((await post("role", { role: "operator" })).status, 400);
	});

	it("saves versions from the browser once, and not over a newer one", async () => {
		const first = save({});
		assert.deepEqual((await post("designs", first)).body, { design: "plate", version: 1 });
		assert.deepEqual((await post("designs", first)).body, { design: "plate", version: 1 });
		assert.deepEqual((await post("designs", save({ design: "plate", base: 1 }))).body, { design: "plate", version: 2 });
		assert.equal((await post("designs", save({ design: "plate", base: 1 }))).status, 409);
		assert.deepEqual((await post("designs", save({ design: "plate", base: 1, anyway: true }))).body, { design: "plate", version: 3 });
		const [design] = await get<Design[]>("designs");
		assert.deepEqual(design!.versions.map(({ number }) => number), [3, 2, 1]);
		assert.deepEqual(design!.versions[0]!.size, [30, 20, 10]);
		assert.equal(design!.versions[0]!.libraryFileId, null);
		for (const url of [design!.versions[0]!.pictures[0]!, design!.versions[0]!.stl]) assert.ok((await fetch(`${URL_}/${url}`)).ok);
	});

	it("refuses other sites, other folders and files that aren't designs", async () => {
		assert.equal((await post("designs", save({}), "https://example.com")).status, 403);
		assert.equal((await post("designs", save({ design: "../plate" }))).status, 400);
		assert.equal((await post("designs", save({ source: { commands: [] } }))).status, 400);
		assert.equal((await post("designs", save({ source: { ...plate, links: { 1: {} } } }))).status, 400);
		assert.equal((await post("cad", { file: { name: "a.sh", base64: "" }, parameters: {} })).status, 400);
	});

	it("rebuilds a design with other parameters, and opens every format", async () => {
		const { body } = (await post("cad", { source: plate, parameters: { span: "2 * 22 mm" } })) as { body: Rebuilt };
		assert.equal(body.parameters[0]!.value, 44);
		assert.deepEqual(body.problems, []);
		assert.equal((await post("cad", { source: plate, parameters: { span: "nonsense" } })).status, 400);
		for (const name of ["block.sc", "block.step", "block.stl", "block.3mf"]) {
			const { body } = (await post("cad", { file: { name, base64: fixture(name).toString("base64") }, parameters: {} })) as { body: Rebuilt };
			assert.equal(Buffer.from(body.stl, "base64").readUInt32LE(80), 116, name);
		}
	});

	it("only changes the draft the page has seen", async () => {
		const events = (await fetch(`${URL_}/api/events`)).body!.pipeThrough(new TextDecoderStream()).getReader();
		let text = "";
		while (!/event: draft\ndata: .*\n/.test(text)) text += (await events.read()).value ?? "";
		const draft = JSON.parse(/event: draft\ndata: (.*)\n/.exec(text)![1]!) as Draft;
		await events.cancel();
		assert.equal(draft.bodies, 0);
		assert.equal((await fetch(`${URL_}/api/draft/${draft.revision}/model.stl`)).status, 404);
		assert.equal((await post("draft", { revision: draft.revision - 1, step: "undo" })).status, 400);
		assert.equal((await post("draft", { revision: draft.revision, step: "undo" })).status, 400);
	});
});

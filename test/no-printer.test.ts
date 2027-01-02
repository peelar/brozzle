// The studio without a printer, and what the browser may do to designs. Needs solidcraft-cli, and no account.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { Chat, ChatEntry, Deleted, Design, MessageAnswer, Project, Rebuilt, SaveRequest } from "../src/api.ts";

const PORT = 8131;
const URL_ = `http://localhost:${PORT}`;
const MAIN = new URL("../test/workspace-server.ts", import.meta.url).pathname;
const fixture = (name: string) => readFileSync(new URL(`../web/verify/fixtures/${name}`, import.meta.url));
const plate = JSON.parse(fixture("plate.json").toString());
const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
const env = process.env;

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

describe("a studio without a printer", { skip: !hasCad && "solidcraft-cli is not installed" }, () => {
	let server: ChildProcess;
	let data: string;
	const start = async () => {
		server = spawn(process.execPath, [MAIN], { env: { ...env, DATA_DIR: data, PORT: String(PORT), ORIGIN: URL_ }, stdio: ["ignore", "pipe", "inherit"] });
		await new Promise<void>((resolve, reject) => {
			server.stdout!.on("data", (text) => String(text).includes("Listening") && resolve());
			server.once("exit", (code) => reject(new Error(`The studio exited with ${code}`)));
		});
	};
	const stop = async () => {
		const gone = new Promise((resolve) => server.once("exit", resolve));
		server.kill("SIGKILL");
		await gone;
	};
	before(async () => {
		data = mkdtempSync(join(tmpdir(), "brozzle-"));
		mkdirSync(join(data, "draft"));
		writeFileSync(join(data, "draft", "123.sc"), "previous session");
		await start();
	});
	after(async () => {
		await stop();
		rmSync(data, { recursive: true });
	});

	it("preserves drafts saved before chat metadata existed", () => {
		assert.equal(readFileSync(join(data, "draft", "123.sc"), "utf8"), "previous session");
	});

	it("says so, and has an empty board", async () => {
		assert.deepEqual(await get("health"), { signedIn: false });
		assert.deepEqual(await get("board"), { planned: [], printing: [], done: [] });
	});

	it("saves versions from the browser once, and not over a newer one", async () => {
		const first = save({});
		assert.deepEqual((await post("designs", first)).body, { design: "plate", version: 1 });
		assert.deepEqual((await post("designs", first)).body, { design: "plate", version: 1 });
		assert.deepEqual((await post("designs", save({ design: "plate", base: 1 }))).body, { design: "plate", version: 2 });
		assert.equal((await post("designs", save({ design: "plate", base: 1 }))).status, 409);
		assert.deepEqual((await post("designs", save({ design: "plate", base: 1, anyway: true }))).body, { design: "plate", version: 3 });
		const [design] = await get<Design[]>("designs");
		assert.deepEqual(
			design!.versions.map(({ number }) => number),
			[3, 2, 1],
		);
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

	const send = async (text: string, chat?: string) => {
		const form = new FormData();
		form.set("id", crypto.randomUUID());
		form.set("text", text);
		if (chat) form.set("chat", chat);
		return ((await (await fetch(`${URL_}/api/messages`, { method: "POST", headers: { origin: URL_ }, body: form })).json()) as MessageAnswer).chat;
	};
	const heard = async (path: string, event: string) => {
		const events = (await fetch(`${URL_}/api/${path}`)).body!.pipeThrough(new TextDecoderStream()).getReader();
		let text = "";
		const pattern = new RegExp(`event: ${event}\\ndata: (.*)\\n`);
		while (!pattern.test(text)) text += (await events.read()).value ?? "";
		await events.cancel();
		return JSON.parse(pattern.exec(text)![1]!);
	};

	it("keeps what is open in a chat to that chat", async () => {
		const chat = await send("A hook");
		const first = async (path: string, until: RegExp) => {
			const events = (await fetch(`${URL_}/api/${path}`)).body!.pipeThrough(new TextDecoderStream()).getReader();
			let text = "";
			while (!until.test(text)) text += (await events.read()).value ?? "";
			await events.cancel();
			return text;
		};
		assert.match(await first(`events?chat=${chat}`, /event: chats\n/), /event: draft\ndata: null\n/);
		assert.doesNotMatch(await first("events", /event: chats\n/), /event: (draft|chat)\n/);
		assert.equal((await fetch(`${URL_}/api/draft/${chat}/1/model.stl`)).status, 404);
		assert.equal((await post("draft", { chat, revision: 1, step: "back" })).status, 400);
		assert.equal((await post("draft", { chat: "999", revision: 1, step: "back" })).status, 400);
	});

	it("archives a chat without losing it, and brings it back when it is written in", async () => {
		const archived = async (chat: string) => (await heard("events", "chats")).find(({ id }: Chat) => id === chat).archived;
		const chat = await send("A shelf");
		const other = await send("A clip");
		assert.equal(await archived(chat), false);

		assert.equal((await post("chats/archive", { chat, archived: true })).status, 200);
		assert.equal(await archived(chat), true);
		assert.equal(await archived(other), false);
		const { entries } = await heard(`events?chat=${chat}`, "chat");
		assert.ok(
			entries.some(({ type, text }: ChatEntry & { text?: string }) => type === "user" && text === "A shelf"),
			"its messages stay",
		);

		assert.equal((await post("chats/archive", { chat, archived: false })).status, 200);
		assert.equal(await archived(chat), false);
		assert.equal((await post("chats/archive", { chat, archived: true })).status, 200);
		await send("Make it wider", chat);
		assert.equal(await archived(chat), false);

		assert.equal((await post("chats/archive", { chat: "999", archived: true })).status, 400);
		assert.equal((await post("chats/archive", { chat })).status, 400);
	});

	it("renames, moves and deletes chats without moving or deleting saved designs", async () => {
		const chat = await send("A wall rack");
		const other = await send("A stand");
		const { design } = (await post("designs", save({ name: "Rack" }))).body;
		const project = async (name: string, chats: string[], designs: Project["designs"]): Promise<Project> => {
			const result = await post("projects", { id: "", revision: 0, name, chats, designs, parts: [] });
			assert.equal(result.status, 200);
			return result.body;
		};
		const first = await project("Hall", [chat, other], [{ design, version: 1, requirement: "" }]);
		const next = await project("Workshop", [], []);
		const old = await project("Storage", [chat, other], []);
		assert.equal((await post("projects/delete", { id: old.id, revision: old.revision })).status, 200);
		const read = async (project: Project) => (await get<Project[]>("projects")).find(({ id }) => id === project.id)!;
		const move = (project: string | null) => post("chats/move", { chat, project });
		for (const title of [" ", "x".repeat(101)]) assert.equal((await post("chats/rename", { chat, title })).status, 400);
		assert.equal((await post("chats/rename", { chat, title: "  Rack v2!  " })).status, 200);
		assert.equal((await move(crypto.randomUUID())).status, 400);
		assert.deepEqual(await read(first), first);
		assert.equal((await move(next.id)).status, 200);
		assert.deepEqual((await read(first)).chats, [other]);
		assert.equal((await post("projects", first)).status, 409);
		assert.equal((await post("projects", next)).status, 409);
		assert.equal((await move(null)).status, 200);
		assert.deepEqual((await read(next)).chats, []);
		assert.equal((await move(next.id)).status, 200);
		assert.equal((await post("chats/delete", { chat: other })).status, 200);

		await stop();
		await start();
		const chats: Chat[] = await heard("events", "chats");
		assert.equal(chats.find(({ id }) => id === chat)?.title, "Rack v2!");
		assert.deepEqual((await read(next)).chats, [chat]);
		assert.ok(!chats.some(({ id }) => id === other));
		assert.equal(await heard(`events?chat=${other}`, "chat"), null);
		assert.equal((await post("chats/rename", { chat: other, title: "Gone" })).status, 400);
		assert.deepEqual(await read(first), { ...first, revision: first.revision + 2, chats: [] });
		assert.ok((await get<Design[]>("designs")).some(({ id }) => id === design));

		// Restoring the project must not return either chat to it.
		const [deleted] = await get<Deleted[]>("projects/deleted");
		assert.equal((await post("projects/restore", { id: deleted!.id })).status, 200);
		assert.deepEqual((await read(old)).chats, []);
	});
});

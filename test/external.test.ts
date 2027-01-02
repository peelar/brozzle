import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { access, signInOwner } from "./access.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { BED_FILE, PLATES_FILE } from "../src/plates.ts";
import { hasSlicer } from "../src/profiles.ts";
import { zipFiles } from "../src/zip.ts";
import { until } from "./driver.ts";
import { createPrinter } from "./printer.ts";

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
for (const connected of [false, true])
	test(
		`MCP without studio AI, ${connected ? "with a simulated printer" : "without a printer"}`,
		{ skip: !hasCad || !hasSlicer(), timeout: 60000 },
		async (t) => {
			const data = mkdtempSync(join(tmpdir(), "mcp-studio-"));

			const printer = connected ? await createPrinter("03000A000000003") : undefined;
			const client = new Client({ name: "test", version: "1" });

			const child = fork(new URL("../src/server.ts", import.meta.url), [], {
				env: {
					...process.env,
					DATA_DIR: data,
					PORT: "0",
					BROZZLE_DESKTOP: "1",
					POLL_MS: "100",
				},
			});
			t.after(async () => {
				await client.close();
				if (child.exitCode === null && !child.signalCode) {
					const exited = once(child, "exit");
					child.kill();
					await exited;
				}
				await printer?.close();
				rmSync(data, { recursive: true, force: true });
			});
			const [port] = await once(child, "message");
			const origin = "http://127.0.0.1:" + port;
			const { cookie, workspace } = await signInOwner(child, origin);
			const folder = join(data, "workspaces", workspace);
			mkdirSync(folder, { recursive: true });
			if (printer) writeFileSync(join(folder, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "Mini", ...printer.address }] }));
			const { key: token } = await (await access(origin, "/access/key", { name: "Test", print: true }, cookie)).json();
			const url = new URL("/mcp", origin);
			const headers = { Authorization: "Bearer " + token };
			assert.equal((await fetch(url, { method: "POST" })).status, 401);
			assert.equal((await fetch(url, { headers: { ...headers, Origin: "https://example.org" }, method: "POST" })).status, 403);
			assert.deepEqual(await (await fetch(origin + "/api/health")).json(), { signedIn: false });
			const transport = connected
				? new StdioClientTransport({
						command: process.execPath,
						args: ["claude-desktop/bridge.mjs"],
						env: { BROZZLE_MCP_URL: url.href, BROZZLE_MCP_TOKEN: token },
					})
				: new StreamableHTTPClientTransport(url, { requestInit: { headers } });
			await client.connect(transport);
			assert.match(client.getInstructions() ?? "", /slicer\.slice/);
			const { tools } = await client.listTools();
			assert.deepEqual(tools.map((t) => t.name).sort(), ["execute", "import_design", "request_print", "search", "upload_url"]);
			const call = async (name: string, args: object = {}, error = false) => {
				const result = await client.callTool({ name, arguments: { ...args } });
				const parts = result.content as { text?: string }[];
				const value = parts
					.map((p) => p.text)
					.filter(Boolean)
					.join("\n");
				assert.equal(result.isError, error, name + " " + value);
				return !error && /^[[{]/.test(value) ? JSON.parse(value) : value;
			};
			await call("approve", {}, true);
			await call("request_print", { queue_item_id: 1, ignore_filament_check: true }, true);
			const run = (code: string, error = false, document = "main", request_id: string = crypto.randomUUID()) =>
				call("execute", { code, document, request_id }, error);
			assert.match(JSON.stringify(await call("search", { query: "rectangular pattern" })), /solid.pattern.rectangular/);
			await run("return process.env", true);
			await run('return await cad.command("file.open",{})', true);
			await run("return await cad.screenshot({width:100000})", true);
			await run('return await cad.batch([{command:"execute",params:{command:"file.open"}}])', true);
			const id = crypto.randomUUID();
			await run('await cad.newDesign("Block"); return await cad.command("solid.box",{length:20,width:20,height:5})', false, "main", id);
			await run("return 1", true, "main", id);
			assert.match(
				await run(
					'await cad.newDesign("Sample");await cad.command("solid.box",{length:20,width:20,height:5});return await designs.save("Sample","First version","one-off",{targets:{x:30,stated:["x"]}})',
					true,
					"trial",
				),
				/Draft only.*30/,
			);
			assert.deepEqual(await run("return await designs.list()"), []);
			const design = await run('return await designs.save("Block","First version")');
			assert.deepEqual(design.size_mm, [20, 20, 5]);
			assert.ok(!design.verification.checks.some(({ kind }: { kind: string }) => kind === "visual"), "The external client owns the AI review.");
			assert.ok((await fetch(design.stl, { headers: { cookie } })).ok);
			assert.equal((await run("return await designs.list()"))[0].design_id, design.design_id);
			if (!printer) {
				assert.ok((await run("return await cad.inspect()")).bodies.length);
				assert.ok((await run('return JSON.stringify(await cad.reference("solidcraft-modeling")).length')) > 100);
				const estimate = await run(
					'const temp=await cad.preview([{command:"solid.pattern.rectangular",params:{bodies:["Body1"],dir1:[1,0,0],count1:2,spacing1:25}}]);return await slicer.estimate(temp,{printer:"Bambu Lab A1 mini 0.4 nozzle",filament:"Bambu PLA Basic @BBL A1M",mode:"prototype",plate:"Textured PEI Plate"})',
				);
				assert.ok(estimate.grams > 0);
				assert.equal((await run("return await cad.inspect()")).bodies.length, 1);
				await run('return await designs.open("block",1)', false, "branch");
				const result = await run('return await cad.batch([{command:"solid.box",params:{length:10,width:10,height:8}}],{dry_run:true})');
				assert.equal(result.rolled_back, true);
				const changed = await run('await cad.command("solid.box",{length:10,width:10,height:8});return await designs.save("Block","Updated")');
				assert.equal(changed.version, 2);
				assert.match(await run('return await designs.save("Block","Stale")', true, "branch"), /newer|saved after/i);
				// An older version opened on purpose is saved without a warning, also as a design of its own.
				await run('return await designs.open("block",1)');
				assert.equal((await run('return await designs.save("Block","From one")')).version, 3);
				assert.equal((await run('return await designs.save("Block copy","Apart","one-off",{new_design:true})')).design_id, "block-copy");
				assert.equal((await run('return await designs.go("block","back")')).version, 1);
				assert.equal((await run("return await designs.list()")).find((d: { design_id: string }) => d.design_id === "block").current, 1);
				assert.equal((await run('return await designs.go("block",2)')).version, 2);
				const sliced = await run(
					'const file=await designs.file("block",1); return await slicer.slice({file_id:file.library_file_id,mode:"prototype",printer:"Bambu Lab A1 mini 0.4 nozzle",filament_presets:["Bambu PLA Basic @BBL A1M"]})',
				);
				assert.ok((await fetch(sliced.gcode, { headers: { cookie } })).ok);
				await run("return await queue.add({library_file_id:123})", true);
				assert.doesNotMatch(client.getInstructions()!, /printers\.(assess|optimize|prepare|recall)/);
				return;
			}
			const limited = new Client({ name: "design", version: "1" });
			const { key } = await (await access(origin, "/access/key", { name: "Design", print: false, workspace: true }, cookie)).json();
			await limited.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: "Bearer " + key } } }));
			assert.doesNotMatch(limited.getInstructions()!, /printers\.(assess|optimize|prepare|recall)/);
			const denied = await limited.callTool({
				name: "execute",
				arguments: { request_id: crypto.randomUUID(), code: 'return await printers.recall({design_id:"block"})' },
			});
			assert.equal(denied.isError, true);
			await limited.close();
			const base = `const [{trays}] = await printers.status(); const plan={file_id:${design.library_file_id},mode:"prototype",tray_id:trays[0].tray_id,filament_presets:[trays[0].preset]};`;
			const files = await run("return await slicer.files()");
			const risk = await run(base + "return await printers.assess({...plan,tray_id:trays[1].tray_id})");
			assert.match(risk.warnings.join(" "), /holds PETG/);
			assert.match(await run(base + "return await printers.prepare({...plan,tray_id:trays[1].tray_id})", true), /holds PETG/);
			const compared = await run(base + "return await printers.optimize({...plan,options:[{supports:false},{rotate_x:90,supports:true}]})");
			for (const entry of compared.options) assert.ok(entry.print_time_minutes > 0 && entry.filament_grams > 0);
			assert.equal(compared.options[1].plan.settings.enable_support, true);
			assert.deepEqual(await run("return await slicer.files()"), files);
			assert.deepEqual(await run("return await queue.list()"), []);
			const request = crypto.randomUUID();
			const selected = `return await printers.prepare(${JSON.stringify(compared.options[1].plan)})`;
			const prepared = await run(selected, false, "main", request);
			assert.equal(prepared.state, "awaiting_approval");
			assert.deepEqual(prepared.rotation_degrees, [90, 0, 0]);
			assert.match(await run(selected, true, "main", request), /Already submitted/);
			assert.equal((await run("return await queue.list()")).length, 1);
			const { queue_item_id } = prepared;
			const prepare = `const [{trays}] = await printers.status()
	const sliced=await slicer.slice({file_id:${design.library_file_id},mode:"prototype",filament_presets:[trays[0].preset]})
	return await queue.add({library_file_id:sliced.library_file_id})`;
			const link = await call("request_print", { queue_item_id });
			assert.equal(prepared.url, link.url);
			const [card] = await run("return await queue.status()");
			assert.equal(card.status, "awaiting_approval");
			assert.ok(!("local" in card));
			assert.equal(link.url, origin + "/prints/" + card.review);
			const review = (queueItemId: unknown) => access(origin, "/api/queue/review", { queueItemId }, cookie);
			assert.equal((await access(origin, "/api/queue/review", { queueItemId: queue_item_id })).status, 401);
			for (const bad of [null, 0, -1, 1.5, String(queue_item_id), {}, Number.MAX_SAFE_INTEGER + 1]) assert.equal((await review(bad)).status, 400);
			assert.deepEqual(await (await review(queue_item_id)).json(), { url: "/prints/" + card.review });
			assert.ok((await fetch(link.url, { headers: { cookie } })).ok);
			assert.equal(printer.files.size, 0);
			for (const job of [null, "", undefined]) assert.equal((await access(origin, "/api/decisions", { job, allow: true }, cookie)).status, 400);
			assert.equal((await access(origin, "/api/decisions", { job: card.job, allow: true }, cookie)).ok, false);
			assert.ok((await access(origin, "/api/decisions", { job: card.review, allow: false }, cookie)).ok);
			await until("declined", async () => (await run("return await queue.status()"))[0].note === "Declined");
			const [a, b] = await Promise.all([review(queue_item_id), review(queue_item_id)]);
			assert.equal(a.status, 200);
			assert.deepEqual(await a.json(), await b.json());
			const history = await run("return await queue.status()");
			assert.equal(history.length, 2);
			assert.notEqual(history[0].review, card.review);
			assert.equal(history[0].agent, "Print queue");
			assert.equal(history[0].status, "awaiting_approval");
			assert.equal((await access(origin, "/api/decisions", { job: history[0].job, allow: true }, cookie)).status, 400);
			assert.equal(printer.files.size, 0);
			assert.equal(printer.starts.length, 0);

			// The owner can rate an approved print without sharing the result with the agent that queued it.
			assert.ok((await access(origin, "/api/decisions", { job: history[0].review, allow: true }, cookie)).ok);
			const current = async () => (await run("return await queue.status()"))[0];
			await until("printing", async () => (await current()).status === "printing");
			await printer.say({ gcode_state: "FINISH", mc_percent: 100 });
			await until("finished", async () => (await current()).status === "done");
			const rating = { job: history[0].job, outcome: { result: "failed", note: "Corner lifted" } };
			assert.ok((await access(origin, "/api/outcomes", rating, cookie)).ok);
			assert.ok(!("finished" in (await current())));
			const recalled = await run('return await printers.recall({design_id:"block"})');
			assert.equal(recalled.prints[0].state, "completed");
			assert.equal(recalled.prints[0].slice_settings.enable_support, "1");
			assert.doesNotMatch(JSON.stringify(recalled), /Corner lifted|failed|"result"|"fits"|"note"|"chat"/);
			assert.ok((await access(origin, "/api/memories", { action: "toggle", enabled: false }, cookie)).ok);
			assert.match(await run('return await printers.recall({design_id:"block"})', true), /recall is off/);
			assert.ok((await access(origin, "/api/memories", { action: "toggle", enabled: true }, cookie)).ok);
			const retry = await run(prepare);
			assert.ok(!("previous_problem_job_id" in retry));
			await call("request_print", { queue_item_id: retry.queue_item_id });
			const pending = await current();
			assert.doesNotMatch(JSON.stringify(pending), /Corner lifted/);
			const ownerCard = () => fetch(origin + "/api/prints/" + pending.review, { headers: { cookie } }).then((response) => response.text());
			assert.match(await ownerCard(), /Corner lifted/);
			assert.ok((await access(origin, "/api/outcomes", { job: rating.job, previous: rating.outcome, outcome: null }, cookie)).ok);
			assert.doesNotMatch(await ownerCard(), /Corner lifted/);
			assert.equal(printer.starts.length, 1);
		},
	);

/** A tray and a lid on two plates of a P1S, side by side as Bambu Studio lays them out. */
function twoPlates() {
	const box = (id: number, [width, depth, height]: [number, number, number]) => {
		const corners = [0, height].flatMap((z) =>
			[`0" y="0`, `${width}" y="0`, `${width}" y="${depth}`, `0" y="${depth}`].map((xy) => `<vertex x="${xy}" z="${z}"/>`),
		);
		const faces = ["021", "032", "456", "467", "015", "054", "126", "165", "237", "276", "304", "347"];
		const triangles = faces.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
		return `<object id="${id}" type="model"><mesh><vertices>${corners.join("")}</vertices><triangles>${triangles.join("")}</triangles></mesh></object>`;
	};
	const plate = (id: number, name: string) =>
		`<plate><metadata key="plater_name" value="${name}"/><model_instance><metadata key="object_id" value="${id}"/></model_instance></plate>`;
	return zipFiles({
		"[Content_Types].xml":
			'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
		"_rels/.rels":
			'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="r1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
		"3D/3dmodel.model": `<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${box(1, [40, 40, 10])}${box(2, [20, 20, 30])}</resources><build><item objectid="1"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 307.2 0 0"/></build></model>`,
		[PLATES_FILE]: `<config>${plate(1, "Tray")}${plate(2, "Lid")}</config>`,
		[BED_FILE]: JSON.stringify({ printable_area: ["0x0", "256x0", "256x256", "0x256"] }),
	});
}

test("MCP workspace access is opt-in, keeps chat links private and cannot choose a fit or start a print", { skip: !hasCad, timeout: 60000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "mcp-projects-"));
	const child = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { PATH: process.env.PATH, SOLIDCRAFT: process.env.SOLIDCRAFT, PORT: "0", DATA_DIR: data, BROZZLE_DESKTOP: "1" },
	});
	t.after(async () => {
		const exit = once(child, "exit");
		child.kill();
		await exit;
		rmSync(data, { force: true, recursive: true });
	});
	const origin = "http://127.0.0.1:" + (await once(child, "message"))[0];
	const { cookie } = await signInOwner(child, origin);
	async function connect(session: string, permissions: object) {
		const client = new Client({ name: "test", version: "1" });
		const { key } = await (await access(origin, "/access/key", { name: "Editor", ...permissions }, session)).json();
		const headers = { Authorization: "Bearer " + key };
		await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", origin), { requestInit: { headers } }));
		t.after(() => client.close());
		async function call(name: string, args: Record<string, unknown>, error = false) {
			const result = await client.callTool({ name, arguments: args });
			const value = (result.content as { text: string }[])[0].text;
			assert.equal(result.isError, error, value);
			return !error && /^[[{]/.test(value) ? JSON.parse(value) : value;
		}
		const run = (code: string, error = false) => call("execute", { code, request_id: crypto.randomUUID() }, error);
		const search = (query: string) => call("search", { query });
		return { client, headers, run, search, call };
	}
	const previous = await connect(cookie, { print: true });
	assert.doesNotMatch(await previous.search("api"), /projects\.|designs\.checks|fits\.|remix\./);
	await previous.run("return await projects.list()", true);
	await previous.run("return await remix.inspect({design:'case',version:1})", true);
	const { client, run, call, search, headers } = await connect(cookie, { workspace: true, print: false });
	assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), ["execute", "import_design", "search", "upload_url"]);
	assert.equal((await fetch(origin + "/api/projects", { headers })).status, 403);
	await call("request_print", { queue_item_id: 1 }, true);
	const overview = await search("api");
	for (const method of [
		"projects.list",
		"projects.save",
		"projects.check",
		"projects.savePart",
		"designs.checks",
		"designs.showInUse",
		"fits.propose",
		"remix.inspect",
		"remix.preview",
		"remix.save",
	]) {
		assert.ok(overview.includes(method), method);
		assert.equal((await search(method)).nativeSchema.type, "object");
	}
	assert.equal((await search("projects.save")).nativeSchema.properties.chats, undefined);
	await run("return await queue.status()", true);
	await run("return await fits.answer({choice:'B'})", true);
	await run("return await memories.list()", true);

	const design = await run(`await cad.newDesign("Case")
		await cad.command("parameters.change",{name:"opening",value:"12 mm"})
		await cad.command("solid.box",{length:30,width:2.4,height:22})
		await cad.command("solid.box",{corner:[5,-1,5],length:"opening",width:5,height:8,operation:"cut"})
		return await designs.save("Case","Cable opening")`);
	assert.equal(design.design_id, "case");
	const source = { design: "case", version: 1 };
	assert.equal((await run("return await remix.inspect(" + JSON.stringify(source) + ")")).closed, true);
	const edit = { ...source, operation: "scale", percent: 110 };
	const preview = await run("return await remix.preview(" + JSON.stringify(edit) + ")");
	assert.match(preview.hash, /^[a-f0-9]{64}$/);
	const copy = { ...edit, hash: preview.hash, name: "Larger", request: crypto.randomUUID() };
	const saveCopy = "return await remix.save(" + JSON.stringify(copy) + ")";
	const larger = await run(saveCopy);
	assert.deepEqual([larger.design, larger.version, larger.project.name], ["larger", 1, "Larger"]);
	assert.deepEqual(await run(saveCopy), larger);
	const checks = () => run('return await designs.checks({design:"case",version:1})');
	assert.equal((await checks()).widths_mm[0].name, "opening");
	const test = await run('return await fits.propose({design:"case",version:1,label:"USB-C plug",parameter:"opening",height:8,wall:2.4,widths:[12,12.5,13]})');
	assert.ok((await fetch(test.stl, { headers: { cookie } })).ok);
	assert.equal(test.url, origin + "/designs/case?v=1");
	assert.equal((await checks()).fits[0].id, test.id);
	const inUse = await run('return await designs.showInUse({design:"case",version:1,filament:"#336699",setting:"table",bought:[]})');
	assert.equal(inUse.url, origin + "/designs/case?v=1");
	const [{ scenes }] = (await (await fetch(origin + "/api/designs", { headers: { cookie } })).json()).filter(({ id }: { id: string }) => id === "case");
	assert.equal(scenes[0].id, inUse.id);
	assert.ok((await fetch(`${origin}/api/scenes/${inUse.id}/0.stl`, { headers: { cookie } })).ok);
	const answered = await access(origin, "/api/fits/result", { id: test.id, choice: "other", printer: "Test printer" }, cookie);
	assert.ok(answered.ok);
	assert.equal((await answered.json()).result.choice, "other");
	assert.equal((await checks()).fits[0].result, undefined);
	const project = {
		id: "",
		revision: 0,
		name: "Bench",
		designs: [{ design: "case", version: 1, fit: test.id, requirement: "Plug clearance" }],
		parts: [
			{
				id: "plug",
				name: "Plug",
				source: "",
				url: "",
				variant: "Straight",
				quantity: 1,
				owned: false,
				reference: { width: 10, depth: 5, height: 6, x: 6, y: -1, z: 6, holes: [] },
			},
		],
	};
	const save = (input: object, error = false) => run("return await projects.save(" + JSON.stringify(input) + ")", error);
	const first = await save(project);
	assert.equal(first.revision, 1);
	assert.ok(!("chats" in first));
	assert.equal((await run("return await projects.list()")).projects[0].id, first.id);
	const read = () => run('return await projects.list({id:"' + first.id + '"})');
	assert.deepEqual(await read(), first);
	const check = `return await projects.check({id:"${first.id}",revision:1,design:"case",version:1})`;
	const report = await run(check);
	assert.equal(report.checks[0].status, "pass");
	assert.equal(report.url, origin + "/projects/" + first.id + "?view=assembly&pin=case.v1");
	const message = new FormData();
	message.set("id", crypto.randomUUID());
	message.set("text", "Cable clearance");
	const { chat } = await (await fetch(origin + "/api/messages", { method: "POST", headers: { origin, cookie }, body: message })).json();
	assert.ok(chat);
	assert.ok((await access(origin, "/api/projects", { ...first, chats: [chat] }, cookie)).ok);
	const current = await read();
	assert.ok(!("chats" in current));
	await save({ ...current, chats: [] }, true);
	await save({ ...current, name: "New name" });
	const [stored] = await (await fetch(origin + "/api/projects", { headers: { cookie } })).json();
	assert.deepEqual(stored.chats, [chat]);
	assert.equal(stored.name, "New name");
	await save(current, true);
	await run(check, true);
	// A form's checkbox sends "on".
	const other = await connect(cookie, { workspace: "on" });
	// The one made for the scaled copy, and this one, which took the case's.
	assert.deepEqual(
		(await other.run("return await projects.list()")).projects.map(({ name }: { name: string }) => name),
		["New name", "Larger"],
	);
	// A key for designs alone hears of no project, not even the one its own design is in.
	const alone = await previous.run('await designs.open("case"); return await designs.save("Case", "Same again")');
	assert.deepEqual([alone.version, alone.project], [2, undefined]);

	// A client on another machine brings files in itself: small ones in the call, others by a single-use upload URL with its own key.
	const stl = Buffer.from(await (await fetch(origin + "/api/designs/case/v1/model.stl", { headers: { cookie } })).arrayBuffer());
	const imported = { file_name: "bracket.stl", request_id: crypto.randomUUID(), content_base64: stl.toString("base64") };
	const bracket = await call("import_design", imported);
	assert.deepEqual([bracket.design_id, bracket.version, bracket.size_mm], ["bracket", 1, [30, 2.4, 22]]);
	assert.deepEqual((await call("import_design", imported)).version, 1);
	const { upload_id, url } = await call("upload_url", {});
	const put = (key: Record<string, string> = headers) => fetch(url, { method: "PUT", headers: key, body: stl });
	assert.equal((await put({})).status, 401);
	assert.equal((await put(other.headers)).status, 404);
	assert.equal((await put()).status, 200);
	assert.equal((await put()).status, 409);
	const next = { file_name: "bracket.stl", request_id: crypto.randomUUID(), upload_id, design: "bracket" };
	assert.equal((await call("import_design", next)).version, 2);
	await call("import_design", { ...next, request_id: crypto.randomUUID() }, true);
	const sheet = Buffer.alloc(134);
	sheet.writeUInt32LE(1, 80);
	sheet.writeFloatLE(10, 108);
	sheet.writeFloatLE(10, 124);
	assert.match(
		await call("import_design", { file_name: "sheet.stl", request_id: crypto.randomUUID(), content_base64: sheet.toString("base64") }, true),
		/not closed/,
	);
	assert.match(
		await call("import_design", { file_name: "case.step", request_id: crypto.randomUUID(), content_base64: stl.toString("base64") }, true),
		/isn't a STEP/,
	);
	assert.equal((await run("return await designs.list()")).filter((d: { design_id: string }) => d.design_id.startsWith("bracket")).length, 1);

	// A project with several plates stays one design, whose plates are files of their own.
	const seedling = { file_name: "seedling.3mf", request_id: crypto.randomUUID(), content_base64: twoPlates().toString("base64") };
	const { plates, ...pair } = await call("import_design", seedling);
	assert.deepEqual([pair.design_id, pair.size_mm], ["seedling", [327.2, 40, 30]]);
	const named = (list: { plate: number; name: string; size_mm: number[] }[]) => list.map(({ plate, name, size_mm }) => [plate, name, size_mm]);
	const expected = [
		[1, "Tray", [40, 40, 10]],
		[2, "Lid", [20, 20, 30]],
	];
	assert.deepEqual(named(plates), expected);
	const file = await run("return await designs.file('seedling')");
	assert.deepEqual([file.library_file_id, named(file.plates)], [null, expected]);
	// A changed version keeps them.
	await run("await designs.open('seedling'); return await designs.save('Seedling', 'Same again')");
	const [again] = (await run("return await designs.versions('seedling')")) as { number: number; plates: { name: string }[] }[];
	assert.deepEqual([again!.number, again!.plates.map(({ name }) => name)], [2, ["Tray", "Lid"]]);
	// So do one made from an older version, though the newest has none, and changes kept when going to another version.
	await call("import_design", { ...imported, request_id: crypto.randomUUID(), design: "seedling" });
	await run(
		"await designs.go('seedling', 'back'); await cad.command('solid.box', { length: 10, width: 10, height: 20 }); return await designs.go('seedling', 1)",
	);
	await run("return await designs.save('Seedling', 'From the first')");
	const versions = (await run("return await designs.versions('seedling')")) as {
		number: number;
		from?: number;
		plates?: { name: string; size: number[] }[];
	}[];
	assert.deepEqual(
		versions.map(({ number, from, plates }) => [number, from, plates?.map(({ size }) => size[2])]),
		[
			[5, 1, [10, 30]],
			[4, 2, [20, 30]],
			[3, 2, undefined],
			[2, 1, [10, 30]],
			[1, undefined, [10, 30]],
		],
	);
});

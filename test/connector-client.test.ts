import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";

const mesh = await readFile(new URL("../web/verify/fixtures/block.stl", import.meta.url));
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

async function listen(t: TestContext, handler: RequestListener) {
	const server = createServer(handler);
	t.after(() => { server.close(); server.closeAllConnections(); });
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	return "http://127.0.0.1:" + address.port;
}

async function setup(t: TestContext) {
	const inbox = await mkdtemp(join(tmpdir(), "brozzle-inbox-"));
	t.after(() => rm(inbox, { recursive: true, force: true }));
	const token = randomBytes(32).toString("base64url");
	const job = { id: randomUUID() as string, name: "../../wrong", bytes: mesh.length, version: 1, sha256: sha(mesh) };
	const state = { data: mesh, downloads: 0, ack: 200, redirect: "", cancelled: false, results: [] as string[] };
	const studio = await listen(t, async (req, res) => {
		assert.equal(req.headers.authorization, "Bearer " + token);
		assert.equal(req.headers.cookie, undefined);
		assert.equal(req.headers["x-api-key"], undefined);
		if (req.url === "/connector/next") {
			if (state.redirect) return res.writeHead(302, { location: state.redirect }).end();
			return res.end(JSON.stringify({ job: state.cancelled ? null : job }));
		}
		if (req.method === "GET") {
			assert.equal(req.url, "/connector/jobs/" + job.id + ".stl");
			state.downloads++;
			return res.end(state.data);
		}
		assert.equal(req.url, "/connector/jobs/" + job.id);
		assert.equal(req.method, "POST");
		let raw = "";
		for await (const chunk of req) raw += chunk;
		const body = JSON.parse(raw);
		assert.deepEqual(body, { sha256: job.sha256, status: body.status });
		state.results.push(body.status);
		res.writeHead(state.ack).end("{}");
	});
	const run = async (env: NodeJS.ProcessEnv = {}) => {
		try {
			const { stdout } = await promisify(execFile)(process.execPath, ["scripts/connector.ts", "--once"], {
				env: { PATH: process.env.PATH, BROZZLE_STUDIO: studio, BROZZLE_CONNECTOR_TOKEN: token, BROZZLE_INBOX: inbox, ...env },
				timeout: 60_000,
			});
			assert.ok(!stdout.includes(token));
			return 0;
		} catch (error) {
			const failure = error as { code: number; stderr: string };
			assert.ok(!failure.stderr.includes(token));
			return failure.code;
		}
	};
	return { job, inbox, state, run };
}

test("the companion ignores remote filenames, never overwrites and retries a lost receipt without a second download", async t => {
	const { job, inbox, state, run } = await setup(t);
	state.ack = 503;
	assert.equal(await run(), 1);
	assert.deepEqual(await readFile(join(inbox, job.id + ".stl")), mesh);
	state.ack = 200;
	assert.equal(await run(), 0);
	assert.deepEqual(state.results, ["saved", "saved"]);
	assert.equal(state.downloads, 1);
	job.sha256 = "0".repeat(64);
	assert.equal(await run(), 1);
	assert.equal(state.downloads, 1);
	job.id = randomUUID();
	job.sha256 = sha(mesh);
	const target = join(inbox, "existing");
	await writeFile(target, "untouched");
	await symlink(target, join(inbox, job.id + ".stl"));
	assert.equal(await run(), 1);
	assert.equal(await readFile(target, "utf8"), "untouched");
	assert.equal(state.results.at(-1), "failed");
});

test("rejects malformed, oversized or altered transfers and cross-origin redirects", async t => {
	const { job, inbox, state, run } = await setup(t);
	let forwarded = false;
	state.redirect = await listen(t, (_, res) => { forwarded = true; res.end("{}"); });
	assert.equal(await run(), 1);
	assert.equal(forwarded, false);
	state.redirect = "";
	assert.equal(await run({ BROZZLE_STUDIO: "http://example.org" }), 1);
	job.id = "../invalid";
	assert.equal(await run(), 1);
	job.id = randomUUID();
	job.bytes = 64 * 1024 * 1024 + 1;
	assert.equal(await run(), 1);
	assert.equal(state.downloads, 0);
	job.bytes = mesh.length;
	job.sha256 = "0".repeat(64);
	assert.equal(await run(), 1);
	job.id = randomUUID();
	state.data = Buffer.from(mesh);
	state.data.writeFloatLE(NaN, 96);
	job.sha256 = sha(state.data);
	assert.equal(await run(), 1);
	assert.deepEqual(state.results, ["failed", "failed"]);
	assert.ok(!(await readdir(inbox)).some(name => name.endsWith(".stl")));
});

test("a transfer interrupted during processing is never repeated", async t => {
	const { job, inbox, state, run } = await setup(t);
	const claim = join(inbox, "." + job.id + ".json");
	await writeFile(claim, JSON.stringify({ sha256: job.sha256, at: Date.now() }));
	assert.equal(await run(), 1);
	assert.deepEqual(state.results, []);
	await writeFile(claim, JSON.stringify({ sha256: job.sha256, at: Date.now() - 16 * 60_000 }));
	assert.equal(await run(), 1);
	assert.deepEqual(state.results, ["failed"]);
	assert.equal(state.downloads, 0);
});

test("only locally sliced output reaches the Moonraker file store, with print disabled, once", async t => {
	const { job, inbox, state, run } = await setup(t);
	const key = randomBytes(16).toString("hex");
	const profile = join(inbox, "test.ini");
	const slicer = join(inbox, "slicer");
	await writeFile(profile, "");
	await writeFile(slicer, `#!/usr/bin/env node
if (process.env.BROZZLE_CONNECTOR_TOKEN || process.env.MOONRAKER_API_KEY) process.exit(1);
require("node:fs").writeFileSync(process.argv[process.argv.indexOf("--output") + 1], "; generated by PrusaSlicer test stub");
`, { mode: 0o700 });
	let uploads = 0;
	const moonraker = await listen(t, async (req, res) => {
		uploads++;
		assert.equal(req.method, "POST");
		assert.equal(req.url, "/server/files/upload");
		assert.equal(req.headers.authorization, undefined);
		assert.equal(req.headers["x-api-key"], key);
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const form = await new Response(Buffer.concat(chunks), { headers: { "content-type": req.headers["content-type"]! } }).formData();
		const file = form.get("file");
		assert.ok(file instanceof File);
		assert.equal(file.name, job.id + ".gcode");
		assert.equal(form.get("print"), "false");
		assert.equal(form.get("root"), "gcodes");
		assert.equal(form.get("checksum"), sha(new Uint8Array(await file.arrayBuffer())));
		assert.equal(await file.text(), "; generated by PrusaSlicer test stub");
		res.end(JSON.stringify({ item: { path: file.name, size: file.size, root: "gcodes" }, print_started: false, print_queued: false }));
	});
	const env = { PRUSASLICER: slicer, PRUSASLICER_PROFILE: profile, MOONRAKER_URL: moonraker, MOONRAKER_API_KEY: key };
	assert.equal(await run({ ...env, PRUSASLICER_PROFILE: undefined }), 1);
	assert.equal(await run(env), 0);
	assert.equal(await run(env), 0);
	assert.equal(uploads, 1);
	assert.deepEqual(state.results, ["uploaded", "uploaded"]);
});

test("a real PrusaSlicer can slice the received STL using a local profile", {
	skip: !process.env.BROZZLE_TEST_PRUSASLICER || !process.env.BROZZLE_TEST_PROFILE,
}, async t => {
	const { job, inbox, state, run } = await setup(t);
	assert.equal(await run({ PRUSASLICER: process.env.BROZZLE_TEST_PRUSASLICER, PRUSASLICER_PROFILE: process.env.BROZZLE_TEST_PROFILE }), 0);
	const gcode = await readFile(join(inbox, job.id + ".gcode"), "utf8");
	assert.match(gcode, /^; generated by PrusaSlicer /);
	assert.match(gcode, /;LAYER_CHANGE/);
	assert.deepEqual(state.results, ["sliced"]);
});

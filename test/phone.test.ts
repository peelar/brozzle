import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { access, invitation, register, signInOwner } from "./access.ts";
import { until } from "./driver.ts";
import { fakeTailscale, HOST } from "./tailscale.ts";

const other = { TCP: { 443: { HTTPS: true } }, Web: { [HOST + ":443"]: { Handlers: { "/": { Proxy: "http://127.0.0.1:1" } } } } };

/** What Tailscale does with a request from a phone: it arrives here from this computer, with the name the phone used. */
const fromPhone = (
	port: number,
	path: string,
	{ body, cookie = "", host = HOST + ":8443", origin = "https://" + host }: { body?: object; cookie?: string; host?: string; origin?: string } = {},
) =>
	new Promise<{ status: number; cookies: string[]; text: string }>((resolve, reject) => {
		const sent = body && JSON.stringify(body);
		request(
			{
				port,
				host: "127.0.0.1",
				path,
				method: sent ? "POST" : "GET",
				headers: { host, cookie, ...(sent && { origin, "content-type": "application/json", "content-length": Buffer.byteLength(sent) }) },
			},
			async (res) => {
				let text = "";
				for await (const chunk of res) text += chunk;
				resolve({ status: res.statusCode!, cookies: res.headers["set-cookie"] ?? [], text });
			},
		)
			.on("error", reject)
			.end(sent);
	});

test("a phone reaches the studio through Tailscale, beside another app's address", { timeout: 60000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "phone-"));
	const tailscale = fakeTailscale(data, structuredClone(other));
	const start = async () => {
		const server = fork(new URL("../src/server.ts", import.meta.url), [], {
			env: { ...process.env, PORT: "0", BROZZLE_DESKTOP: "1", DATA_DIR: data, TAILSCALE: tailscale.command },
		});
		return { server, port: (await once(server, "message"))[0] as number };
	};
	const stop = async () => {
		const exit = once(studio.server, "exit");
		studio.server.kill();
		await exit;
	};
	let studio = await start();
	t.after(async () => {
		await stop();
		rmSync(data, { recursive: true, force: true });
	});
	const origin = "http://127.0.0.1:" + studio.port;
	const { cookie } = await signInOwner(studio.server, origin);
	const state = async () => (await fetch(origin + "/phone", { headers: { cookie } })).json();
	const post = (path: string, body: object) => access(origin, path, body, cookie);

	tailscale.write({ status: { BackendState: "NeedsLogin" }, serve: other });
	assert.deepEqual(await state(), { tailscale: "signed-out" });
	tailscale.write({ status: { BackendState: "Running", CertDomains: null }, serve: other });
	assert.deepEqual(await state(), { tailscale: "no-https" });
	tailscale.write({ serve: other });
	assert.deepEqual(await state(), { tailscale: "ready" });
	assert.equal((await post("/access/new-code", {})).status, 400);
	assert.equal((await fromPhone(studio.port, "/login")).status, 403);

	assert.equal((await post("/access/phone", { on: true })).status, 200);
	const address = `https://${HOST}:8443`;
	assert.deepEqual(await state(), { address, tailscale: "ready" });
	assert.deepEqual(tailscale.read().serve.Web![HOST + ":443"], other.Web[HOST + ":443"], "the other app keeps its address");

	const { link, qr } = await (await post("/access/new-code", {})).json();
	assert.ok(link.startsWith(address + "/login#code="));
	assert.match(qr, /^<svg/);
	const code = link.split("#code=")[1];
	await until("the studio answers at the new address", async () => (await fromPhone(studio.port, "/login")).status === 200);
	assert.equal((await fromPhone(studio.port, "/access/use-code", { body: { code }, origin })).status, 403, "a page of the other address can't post here");
	const entered = await fromPhone(studio.port, "/access/use-code", { body: { code } });
	assert.equal(entered.status, 200);
	assert.match(entered.cookies[0]!, /^__Secure-.*; Secure/i);
	const phone = entered.cookies.map((entry) => entry.split(";")[0]).join("; ");
	assert.equal((await fromPhone(studio.port, "/api/designs", { cookie: phone })).status, 200);
	const toggled = { body: { action: "toggle", enabled: false }, cookie: phone };
	assert.equal((await fromPhone(studio.port, "/api/memories", toggled)).status, 200);
	assert.equal((await fromPhone(studio.port, "/api/memories", { ...toggled, origin: "https://example.com" })).status, 403);
	assert.equal((await fromPhone(studio.port, "/login", { host: "example.com" })).status, 403);

	// The studio's own port changes. Tailscale follows it, and the phone stays signed in.
	await stop();
	studio = await start();
	const now = `http://127.0.0.1:${studio.port}`;
	await until("Tailscale leads to the new port", async () => JSON.stringify(tailscale.read()).includes(now));
	assert.equal((await fromPhone(studio.port, "/api/designs", { cookie: phone })).status, 200);

	// Tailscale forgets the entry, as after a reset. Settings puts it back at the same address.
	const { cookie: again } = await signInOwner(studio.server, now);
	tailscale.write({ serve: structuredClone(other) });
	assert.deepEqual(await (await fetch(now + "/phone", { headers: { cookie: again } })).json(), { address, tailscale: "ready" });
	assert.match(JSON.stringify(tailscale.read().serve.Web?.[HOST + ":8443"]), new RegExp(now));
	tailscale.write({ status: { BackendState: "Stopped" }, serve: tailscale.read().serve });
	assert.equal((await access(now, "/access/phone", { on: false }, again)).status, 502);
	tailscale.write({ serve: tailscale.read().serve });
	assert.equal((await access(now, "/access/phone", { on: false }, again)).status, 200);
	assert.deepEqual(tailscale.read().serve, other);
	assert.equal((await fromPhone(studio.port, "/login")).status, 403);
});

test("only the owner shares the studio, and an HTTPS studio uses its own address", { timeout: 60000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "phone-"));
	const tailscale = fakeTailscale(data);
	const start = async (env: NodeJS.ProcessEnv) => {
		const server = fork(new URL("../src/server.ts", import.meta.url), [], {
			silent: true,
			env: { ...process.env, DATA_DIR: data, OPEN_REGISTRATION: "1", TAILSCALE: tailscale.command, ...env },
		});
		t.after(() => server.kill());
		return server;
	};
	const server = await start({ PORT: "0", BROZZLE_DESKTOP: "1" });
	const port = (await once(server, "message"))[0];
	const origin = "http://127.0.0.1:" + port;
	await register(origin, invitation(data));
	const guest = await register(origin, "");
	assert.equal((await access(origin, "/access/phone", { on: true }, guest.cookie)).status, 403);
	assert.deepEqual(await (await fetch(origin + "/phone", { headers: { cookie: guest.cookie } })).json(), {});
	const exit = once(server, "exit");
	server.kill();
	await exit;

	// Turned on before the studio got an HTTPS address of its own, which counts from then on.
	writeFileSync(join(data, "phone.json"), JSON.stringify({ port: 443, target: origin, origin: "https://" + HOST }));
	const hosted = await start({ PORT: String(port), ORIGIN: "https://brozzle.example.com" });
	await once(hosted.stdout!, "data");
	const host = "brozzle.example.com";
	const login = await fromPhone(port, "/access/login", { host, body: guest.credentials });
	const cookie = login.cookies.map((entry) => entry.split(";")[0]).join("; ");
	assert.deepEqual(JSON.parse((await fromPhone(port, "/phone", { host, cookie })).text), { address: "https://" + host });
	const { link } = JSON.parse((await fromPhone(port, "/access/new-code", { host, cookie, body: {} })).text);
	assert.equal((await fromPhone(port, "/access/use-code", { host, body: { code: link.split("#code=")[1] } })).status, 200);
	assert.equal((await fromPhone(port, "/login", { host: HOST })).status, 403);
	assert.deepEqual(tailscale.read().serve, {});
});

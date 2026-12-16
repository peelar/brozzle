import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { access, register } from "./access.ts";
import { until } from "./driver.ts";

// Capture Cloudflare requests only in the server and CLI children. No messages leave the test.
const capture = `
globalThis.fetch = async (input, init) => {
	const request = new Request(input, init);
	const body = await request.json();
	process.send({ url: request.url, method: request.method, authorization: request.headers.get("authorization"), body });
	if (body.to === "rejected@example.org")
		return Response.json({ success: true, result: { delivered: [], queued: [], permanent_bounces: [body.to] } });
	if (body.to === "invited@example.org") return Response.json({ success: true, result: { delivered: [], queued: [body.to] } });
	return Response.json({ success: true, result: { delivered: [body.to], queued: [] } });
};`;
type Message = { url: string; method: string; authorization: string; body: { to: string; from: string; subject: string; text: string } };

function codeOf(mail: Message) {
	const code = mail.body.text.match(/^[\w.-]{6,}$/m)?.[0];
	assert.ok(code, "the email should include a code on its own line");
	return code;
}

const transport = {
	execArgv: ["--import", "data:text/javascript," + encodeURIComponent(capture)],
	env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: "a".repeat(32), CLOUDFLARE_API_TOKEN: crypto.randomUUID(), MAIL_FROM: "studio@example.org" },
};

test("only verified studio accounts can recover by email, and reset codes work once", { timeout: 30000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "mail-"));
	const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token, MAIL_FROM: from } = transport.env;
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		...transport,
		env: { ...transport.env, PORT: "0", BROZZLE_DESKTOP: "1", DATA_DIR: data, OPEN_REGISTRATION: "1" },
	});
	t.after(async () => {
		if (server.exitCode === null && server.signalCode === null) {
			const exit = once(server, "exit");
			server.kill();
			await exit;
		}
		rmSync(data, { recursive: true, force: true });
	});
	const [{ invitation }] = await once(server, "message");
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const messages: Message[] = [];
	server.on("message", (mail) => messages.push(mail as Message));
	const codeFor = async (recipient: string) => {
		const mail = await until("the studio submits an email", async () => messages.shift());
		assert.equal(mail.method, "POST");
		assert.equal(mail.url, `https://api.cloudflare.com/client/v4/accounts/${account}/email/sending/send`);
		assert.equal(mail.authorization, "Bearer " + token);
		assert.equal(mail.body.from, from);
		assert.equal(mail.body.to, recipient);
		assert.ok(mail.body.subject);
		return codeOf(mail);
	};
	const info = async (cookie = "") => (await fetch(origin + "/access", { headers: { cookie } })).json();
	const forgot = async (email: string) => {
		const response = await access(origin, "/access/forgot", { email });
		assert.equal(response.status, 200);
		return response.json();
	};
	assert.equal((await info()).mail, true);
	assert.equal((await access(origin, "/access/send-verification", {})).status, 401);
	const a = await register(origin, invitation);
	const verify = await codeFor(a.credentials.email);
	const b = await register(origin, "");
	await codeFor(b.credentials.email);
	const unknown = await forgot("unknown@example.org");
	assert.deepEqual(await forgot(b.credentials.email), unknown);
	assert.equal((await access(origin, "/access/verify", { code: verify }, b.cookie)).ok, false);
	assert.equal((await info(a.cookie)).verified, false);
	assert.equal((await info(b.cookie)).verified, false);
	assert.ok((await access(origin, "/access/verify", { code: verify }, a.cookie)).ok);
	assert.equal((await info(a.cookie)).verified, true);
	assert.deepEqual(await forgot(a.credentials.email), unknown);
	const code = await codeFor(a.credentials.email);
	assert.notEqual(code, verify);
	assert.deepEqual(await forgot(a.credentials.email), unknown);
	assert.deepEqual(await forgot(a.credentials.email), unknown);
	const password = crypto.randomUUID();
	assert.ok((await access(origin, "/access/reset", { code, password })).ok);
	assert.equal((await info(a.cookie)).workspace, undefined);
	assert.equal((await info(b.cookie)).workspace, b.workspace);
	assert.equal((await access(origin, "/access/reset", { code, password: crypto.randomUUID() })).ok, false);
	assert.equal((await access(origin, "/access/login", a.credentials)).ok, false);
	const login = await access(origin, "/access/login", { email: a.credentials.email, password });
	assert.equal((await login.json()).workspace, a.workspace);
	const resend = () => access(origin, "/access/send-verification", {}, b.cookie);
	assert.ok((await resend()).ok);
	const secondCode = await codeFor(b.credentials.email);
	assert.equal((await resend()).status, 429);
	assert.ok((await access(origin, "/access/verify", { code: secondCode }, b.cookie)).ok);
	assert.equal((await info(b.cookie)).verified, true);
	// A bounce must not strand the new account, and a manual retry must report the delivery failure.
	const email = "rejected@example.org";
	const signup = await access(origin, "/access/signup", { email, password: crypto.randomUUID() });
	assert.equal(signup.status, 200);
	const cookie = signup.headers.getSetCookie().map((entry) => entry.split(";")[0]).join("; ");
	await codeFor(email);
	const rejected = await access(origin, "/access/send-verification", {}, cookie);
	assert.equal(rejected.status, 502);
	const rejectedCode = await codeFor(email);
	assert.ok(!(await rejected.text()).includes(rejectedCode));
	assert.equal((await info(cookie)).verified, false);
	assert.deepEqual(messages, []);
});

test("emailed invitations are cancelled if Cloudflare rejects them", { timeout: 30000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "invitations-"));
	const origin = "https://studio.example.org";
	t.after(() => rmSync(data, { recursive: true, force: true }));
	const invite = async (email: string, accepted: boolean) => {
		const child = fork(new URL("../scripts/access.ts", import.meta.url), ["invite", email], {
			...transport,
			silent: true,
			env: { ...transport.env, ORIGIN: origin, DATA_DIR: data },
		});
		let output = "";
		for (const stream of [child.stdout!, child.stderr!]) stream.on("data", (chunk) => output += chunk);
		const calls: Message[] = [];
		child.on("message", (mail) => calls.push(mail as Message));
		const [status] = await once(child, "close");
		assert.equal(status === 0, accepted);
		assert.equal(calls.length, 1);
		const mail = calls[0]!;
		assert.equal(mail.body.to, email);
		assert.ok(mail.body.text.includes(origin));
		const code = codeOf(mail);
		assert.ok(!output.includes(code));
		return createHash("sha256").update(code).digest("hex");
	};
	const accepted = await invite("invited@example.org", true);
	await invite("rejected@example.org", false);
	const db = new DatabaseSync(join(data, "accounts.sqlite"), { readOnly: true });
	t.after(() => db.close());
	assert.deepEqual(db.prepare("SELECT digest FROM invitations").all().map((row) => row.digest), [accepted]);
});

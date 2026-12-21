import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { access, cookies, ownerCode, paired, signInOwner } from "./access.ts";

test("the Mac app's code signs one browser in, once, without a password", { timeout: 60000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "login-code-"));
	const server = fork(new URL("../src/server.ts", import.meta.url), [], { env: { ...process.env, PORT: "0", BROZZLE_DESKTOP: "1", DATA_DIR: data } });
	t.after(async () => {
		const exit = once(server, "exit");
		server.kill();
		await exit;
		rmSync(data, { recursive: true, force: true });
	});
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const get = (path: string, cookie = "", agent = "") => fetch(origin + path, { headers: { cookie, "user-agent": agent } });
	const use = (code: string) => access(origin, "/access/use-code", { code });

	const app = await signInOwner(server, origin);
	const me = await (await get("/access", app.cookie, "Electron/45")).json();
	assert.deepEqual([me.app, me.mac], [true, true]);

	// Another browser gets its own session of the same account.
	const code = await ownerCode(server);
	const page = await get("/login");
	assert.equal(page.status, 200);
	assert.equal(
		(await fetch(origin + "/access/use-code", { method: "POST", headers: { origin: "https://example.com" }, body: JSON.stringify({ code }) })).status,
		403,
	);
	const entered = await use(code);
	assert.equal(entered.status, 200);
	assert.match(entered.headers.getSetCookie()[0]!, /HttpOnly/i);
	const phone = cookies(entered);
	assert.notEqual(phone, app.cookie);
	assert.equal((await (await get("/access", phone)).json()).workspace, app.workspace);
	assert.equal((await use(code)).status, 403);
	assert.equal((await use("")).status, 403);

	const db = new DatabaseSync(join(data, "accounts.sqlite"));
	t.after(() => db.close());
	assert.equal(db.prepare("SELECT count(*) AS users FROM user").get()!.users, 1);

	// A device stays signed in for 30 days without use. Using it on a later day starts them again, in the cookie too.
	const left30 = () =>
		(Date.parse(String(db.prepare("SELECT expiresAt FROM session ORDER BY createdAt DESC LIMIT 1").get()!.expiresAt)) - Date.now()) / 86400000;
	assert.ok(Math.abs(left30() - 30) < 0.01);
	db.prepare("UPDATE session SET expiresAt = ? WHERE id = (SELECT id FROM session ORDER BY createdAt DESC LIMIT 1)").run(
		new Date(Date.now() + 10 * 86400000).toISOString(),
	);
	const used = await get("/settings", phone);
	assert.equal(used.status, 200);
	assert.ok(Math.abs(left30() - 30) < 0.01);
	assert.match(used.headers.getSetCookie()[0] ?? "", /Max-Age=2592000/);
	const late = await ownerCode(server);
	assert.ok(!JSON.stringify(db.prepare("SELECT * FROM login_codes").all()).includes(late));
	db.prepare("UPDATE login_codes SET expires = ?").run(Date.now() - 1);
	assert.equal((await use(late)).status, 403);

	const keyResponse = await access(origin, "/access/key", { name: "Test agent" }, app.cookie);
	assert.equal(keyResponse.status, 200);
	const { key } = await keyResponse.json();
	assert.ok(key);
	const { sessions: fresh } = await (await get("/settings", app.cookie)).json();
	const current = fresh.find((session: { current: boolean }) => session.current).id;
	// An active device can have been paired more than 30 days ago. Its expiry is still in the future.
	db.prepare("UPDATE session SET createdAt = ? WHERE id = ?").run(new Date(Date.now() - 31 * 86400000).toISOString(), current);
	assert.equal((await (await get("/access", app.cookie)).json()).workspace, app.workspace);
	const settings = await get("/settings", app.cookie);
	assert.equal(settings.status, 200, "an older, unexpired session can open Settings");
	const { sessions, keys } = await settings.json();
	assert.equal(sessions.length, 2);
	assert.equal(sessions.find((session: { current: boolean }) => session.current)?.id, current);
	assert.deepEqual(
		keys.map(({ name }: { name: string }) => name),
		["Test agent"],
	);
	assert.ok(!JSON.stringify(keys).includes(key));

	// The older session can sign the phone out, and stays signed in itself.
	const left = await ownerCode(server);
	const { id } = sessions.find((session: { current: boolean }) => !session.current);
	assert.ok((await access(origin, "/access/revoke", { id }, app.cookie)).ok);
	assert.equal((await get("/settings", phone)).status, 401);
	assert.equal((await get("/settings", app.cookie)).status, 200);
	assert.equal((await use(left)).status, 403, "a code from before can't bring it back");
	db.prepare("UPDATE session SET expiresAt = ? WHERE id = ?").run(new Date(Date.now() - 60000).toISOString(), current);
	assert.equal((await access(origin, "/access/revoke", { id }, app.cookie)).status, 401);
	assert.equal((await get("/settings", app.cookie)).status, 401);
});

test("a studio that had email accounts pairs its devices into the first account's workspace", { timeout: 60000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "login-code-"));
	const server = fork(new URL("../src/server.ts", import.meta.url), [], { env: { ...process.env, PORT: "0", BROZZLE_DESKTOP: "1", DATA_DIR: data } });
	t.after(async () => {
		const exit = once(server, "exit");
		server.kill();
		await exit;
		rmSync(data, { recursive: true, force: true });
	});
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	// As the studio left it: the host's account with a password and a design, and someone the host invited later.
	const db = new DatabaseSync(join(data, "accounts.sqlite"));
	t.after(() => db.close());
	const user = db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)");
	user.run("guest", "Guest", "guest@example.org", "2026-03-01T00:00:00.000Z", "2026-03-01T00:00:00.000Z");
	user.run("host", "Host", "host@example.org", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
	db.prepare(
		"INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('a', 'host', 'credential', 'host', 'hash', ?, ?)",
	).run("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
	db.prepare("INSERT INTO workspaces VALUES ('kept', 'host'), ('other', 'guest')").run();
	for (const folder of ["kept", "other"]) {
		const design = join(data, "workspaces", folder, "designs", "hook");
		mkdirSync(join(design, "v1"), { recursive: true });
		writeFileSync(
			join(design, "v1", "version.json"),
			JSON.stringify({ number: 1, note: "", createdAt: "2026-01-02T00:00:00.000Z", size: [1, 2, 3], libraryFileId: null }),
		);
		writeFileSync(join(design, "design.json"), JSON.stringify({ name: "Hook", kind: "one-off" }));
	}

	const phone = await signInOwner(paired(data), origin);
	assert.equal(phone.workspace, "kept");
	const designs = await (await fetch(origin + "/api/designs", { headers: { cookie: phone.cookie } })).json();
	assert.deepEqual(
		designs.map(({ id }: { id: string }) => id),
		["hook"],
	);
	assert.equal((await signInOwner(server, origin)).workspace, "kept", "the Mac app's window too");
	// A code the other account made before it no longer opens anything: the studio has one owner, and the other's folder stays as it was.
	db.prepare("INSERT INTO login_codes VALUES (?, 'guest', ?)").run(createHash("sha256").update("guest-code").digest("hex"), Date.now() + 60000);
	const guest = cookies(await access(origin, "/access/use-code", { code: "guest-code" }));
	assert.match(guest, /session_token/);
	assert.equal((await fetch(origin + "/api/designs", { headers: { cookie: guest } })).status, 401);
	assert.equal((await (await fetch(origin + "/access", { headers: { cookie: guest } })).json()).workspace, undefined);
	assert.equal(db.prepare("SELECT count(*) AS users FROM user").get()!.users, 2);
	// Only the owner's share links open.
	const share = db.prepare("INSERT INTO shares (id, workspace, design, version, title, created, kind) VALUES (?, ?, 'hook', 0, 'Hook', 0, 'design')");
	share.run("owners-link", "kept");
	share.run("guests-link", "other");
	assert.equal((await fetch(origin + "/shared/owners-link")).status, 200);
	assert.equal((await fetch(origin + "/shared/guests-link")).status, 404);
});

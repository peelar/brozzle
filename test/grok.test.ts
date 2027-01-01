// The Grok sign-in against a made-up xAI.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createModels } from "@earendil-works/pi-ai";
import { until } from "./driver.ts";

const data = (process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "grok-")));
// A key on the host must neither connect Grok nor be billed.
process.env.XAI_API_KEY = "host-key";
after(() => rmSync(data, { recursive: true, force: true }));

let codes = 0;
/** What xAI answers for each device code, once the person has decided. */
const answers = new Map<string, Response>();
let started: () => Response = () => {
	const code = `CODE-${++codes}`;
	const url = "https://accounts.x.ai/oauth2/device";
	return Response.json({
		device_code: code,
		user_code: code,
		verification_uri: url,
		verification_uri_complete: `${url}?user_code=${code}`,
		expires_in: 1800,
		interval: 0.01,
	});
};
const refreshed: string[] = [];
globalThis.fetch = async (input, init) => {
	const body = new URLSearchParams(init?.body as URLSearchParams);
	if (input === "https://auth.x.ai/oauth2/device/code") return started();
	assert.equal(input, "https://auth.x.ai/oauth2/token");
	if (body.get("grant_type") === "refresh_token") {
		refreshed.push(body.get("refresh_token")!);
		return Response.json({ access_token: "renewed", refresh_token: "next", expires_in: 3600 });
	}
	return answers.get(body.get("device_code")!) ?? Response.json({ error: "authorization_pending" }, { status: 400 });
};
const allow = (code: string) => answers.set(code, Response.json({ access_token: `token-${code}`, refresh_token: "r", expires_in: 3600 }));
const refuse = (code: string, error: string) => answers.set(code, Response.json({ error }, { status: 400 }));

const { FileCredentialStore } = await import("../src/auth.ts");
const { createGrokProvider } = await import("../src/grok.ts");

const studio = async (valid?: number) => {
	const credentials = new FileCredentialStore();
	await credentials.delete("xai");
	const models = createModels({ credentials });
	let moved = 0;
	const grok = createGrokProvider(models, async () => void moved++, valid);
	grok.register(models);
	await grok.check(models);
	return { credentials, models, grok, moved: () => moved };
};

test("connects once its code is allowed, for the browser that asked, and ends the others", async () => {
	const { credentials, models, grok, moved } = await studio();
	assert.equal(grok.connected(), false, "a key on the host is not a sign-in");
	assert.ok(grok.models(models).every((model) => !model.recommendation));

	await grok.signIn!("phone");
	await grok.signIn!("laptop");
	const { link, code } = grok.status("phone");
	assert.equal(link, `https://accounts.x.ai/oauth2/device?user_code=${code}`);
	assert.notEqual(grok.status("laptop").code, code);
	assert.equal(grok.status("tablet").link, undefined, "no other device sees the link");
	await grok.signIn!("phone");
	assert.equal(grok.status("phone").code, code, "asking again keeps the link");

	allow(code!);
	await until("the sign-in ends", async () => grok.connected() && !grok.busy());
	assert.deepEqual(grok.status("laptop"), { id: "grok", name: "Grok", auth: "oauth", connected: true });
	assert.equal(moved(), 1);
	assert.equal((await models.getAuth("xai"))?.auth.apiKey, `token-${code}`);
	assert.equal(grok.models(models).find(({ id }) => id === grok.defaults().model)?.recommendation?.caption, "For simple designs");

	await grok.disconnect(models);
	assert.equal(grok.connected(), false);
	assert.equal(await credentials.read("xai"), undefined);
});

test("renews an expired sign-in", async () => {
	const { credentials, models, grok } = await studio();
	await credentials.modify("xai", async () => ({ type: "oauth", access: "old", refresh: "before", expires: 0 }));
	await grok.check(models);
	assert.equal(grok.connected(), true);
	assert.deepEqual(refreshed, ["before"]);
	assert.equal((await models.getAuth("xai"))?.auth.apiKey, "renewed");
});

test("says why a sign-in ended and starts over", async () => {
	const { grok } = await studio();
	for (const [error, reason] of [
		["access_denied", "declined"],
		["expired_token", "expired"],
		["server_error", "failed"],
	] as const) {
		await grok.signIn!("phone");
		const { code, error: before } = grok.status("phone");
		assert.equal(before, undefined, "a new attempt clears the last reason");
		refuse(code!, error);
		await until("the sign-in ends", async () => !grok.busy());
		assert.deepEqual(grok.status("phone"), { id: "grok", name: "Grok", auth: "oauth", connected: false, error: reason });
	}
});

test("a sign-in nobody answers ends, and one that can't start says so", async () => {
	const { grok } = await studio(200);
	await grok.signIn!("phone");
	await until("the sign-in ends", async () => !grok.busy());
	assert.equal(grok.status("phone").error, "expired");

	started = () => Response.json({ error: "down" }, { status: 503 });
	await assert.rejects(grok.signIn!("phone"), /couldn't start/);
	assert.equal(grok.busy(), false);
});

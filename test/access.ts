import assert from "node:assert/strict";
import { execFileSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";

export async function access(origin: string, route: string, data: object, cookie = "") {
	return fetch(origin + route, { headers: { origin, cookie, "content-type": "application/json" }, method: "POST", body: JSON.stringify(data) });
}
export const cookies = (res: Response) =>
	res.headers
		.getSetCookie()
		.map((s) => s.split(";")[0])
		.join("; ");
/** A code for a first account with a password, as the host of a studio makes it. */
export const invitation = (data: string) =>
	execFileSync(process.execPath, ["scripts/access.ts", "invite"], { env: { ...process.env, DATA_DIR: data, ORIGIN: "" }, encoding: "utf8" }).trim();
/** A code for the owner, as the Mac app gets it. */
export async function ownerCode(server: ChildProcess): Promise<string> {
	const answer = once(server, "message");
	server.send("login-code");
	return (await answer)[0].code;
}
export async function signInOwner(server: ChildProcess, origin: string) {
	const res = await access(origin, "/access/use-code", { code: await ownerCode(server) });
	assert.equal(res.status, 200);
	const cookie = cookies(res);
	return { cookie, workspace: String((await (await fetch(origin + "/access", { headers: { cookie } })).json()).workspace) };
}
export async function register(origin: string, code: string) {
	const credentials = { email: crypto.randomUUID() + "@example.org", password: crypto.randomUUID(), name: "Test" };
	const res = await access(origin, "/access/signup", { ...credentials, code });
	assert.equal(res.status, 200);
	return { cookie: cookies(res), credentials, workspace: String((await res.json()).workspace) };
}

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
/** A code for the owner, as the host of a studio makes it with `npm run access -- pair`. */
export const paired = (data: string) =>
	execFileSync(process.execPath, ["scripts/access.ts", "pair"], { env: { ...process.env, DATA_DIR: data, ORIGIN: "http://localhost:8080" }, encoding: "utf8" })
		.trim()
		.split("#code=")[1]!;
/** A code for the owner, as the Mac app gets it. */
export async function ownerCode(server: ChildProcess): Promise<string> {
	const answer = once(server, "message");
	server.send("login-code");
	return (await answer)[0].code;
}
/** Signs a browser in with a code from the Mac app's studio, or from `paired`. */
export async function signInOwner(from: ChildProcess | string, origin: string) {
	const res = await access(origin, "/access/use-code", { code: typeof from === "string" ? from : await ownerCode(from) });
	assert.equal(res.status, 200);
	const cookie = cookies(res);
	return { cookie, workspace: String((await (await fetch(origin + "/access", { headers: { cookie } })).json()).workspace) };
}

import assert from "node:assert/strict";
export async function access(origin: string, route: string, data: object, cookie = "") {
	return fetch(origin + route, { headers: { origin, cookie, "content-type": "application/json" }, method: "POST", body: JSON.stringify(data) });
}
export async function register(origin: string, code: string) {
	const credentials = { email: crypto.randomUUID() + "@example.org", password: crypto.randomUUID(), name: "Test" };
	const res = await access(origin, "/access/signup", { ...credentials, code });
	assert.equal(res.status, 200);
	const cookie = res.headers
		.getSetCookie()
		.map((s) => s.split(";")[0])
		.join("; ");
	return { cookie, credentials, workspace: String((await res.json()).workspace) };
}

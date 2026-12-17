import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stl } from "./landing/cup.js";

// Every directed edge has one reverse edge, including the floor and lip.
function checkMesh(bytes) {
	const view = new DataView(bytes);
	assert.equal(bytes.byteLength, 84 + view.getUint32(80, true) * 50);
	const edges = new Set();
	for (let offset = 84; offset < bytes.byteLength; offset += 50) {
		const vertices = [0,1,2].map(n => [0,1,2].map(k => view.getFloat32(offset+12+n*12+k*4, true)).join(","));
		for (let i=0;i<3;i++) {
			const a=vertices[i], b=vertices[(i+1)%3];
			assert.notEqual(a,b);
			assert.ok(!edges.has(a+"/"+b));
			if (!edges.delete(b+"/"+a)) edges.add(a+"/"+b);
		}
	}
	assert.equal(edges.size,0);
}
export async function verifyAccounts(browser, origin) {
	for (const twist of [0,65,120]) checkMesh(stl(twist));
	const phone = await browser.newPage({ viewport: { width:390, height:844 }, isMobile:true, hasTouch:true });
	phone.setDefaultTimeout(7500);
	const errors=[];
	phone.on("pageerror", e=>errors.push(e.message));
	await phone.goto(origin);
	await phone.locator("#twist").fill("45");
	await phone.getByText("45°").waitFor();
	const downloaded = phone.waitForEvent("download");
	await phone.locator("#stl").click();
	const file = await downloaded;
	assert.equal(file.suggestedFilename(), "brozzle-cup-45.stl");
	assert.deepEqual(await readFile(await file.path()), Buffer.from(stl(45)));
	const openAccount = async () => {
		await phone.getByRole("link", {name:"Account"}).click();
		await phone.locator("#logout").waitFor();
	};
	const fill = async (pass) => {
		await phone.fill("[name=username]", "workbench");
		await phone.fill("[name=password]", pass);
		await phone.locator("[type=submit]").click();
	};
	const chooseServer = async () => {
		assert.equal(await phone.locator(".shell").count(), 0);
		assert.equal(await phone.getByLabel("Studio address").isVisible(), false);
		await phone.getByText("Scan the code with your phone’s camera.").waitFor();
		await phone.getByText("Or type the studio’s address").click();
		assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	};
	const scope = () => phone.locator("html").getAttribute("data-library");
	const password = crypto.randomUUID();
	await phone.locator("#join").click();
	await fill(password);
	await phone.waitForURL(origin+"/chat");
	await phone.getByRole("heading", { name: "Get started", exact: true }).waitFor();
	const id = await scope();
	assert.match(id,/^[a-f0-9]{64}$/);
	await phone.reload();
	assert.equal(await scope(),id);
	const cookies = await phone.context().cookies();
	assert.ok(cookies.some(c=>c.httpOnly && c.secure && c.sameSite==="Lax"));
	await openAccount();
	await phone.locator("#logout").click();
	await phone.locator("#login").waitFor();
	const replay = await fetch(origin+"/account/session",{headers:{Cookie:cookies.map(c=>c.name+"="+c.value).join("; ")}});
	assert.equal((await replay.json()).user,null);
	await phone.getByRole("link", { name: "Connect to your studio" }).click();
	await phone.waitForURL(origin+"/chat");
	assert.equal(await scope(),"guest");
	await phone.getByRole("heading", { name: "Get started", exact: true }).waitFor();
	await chooseServer();
	await phone.getByRole("link", { name: "Try it in the browser" }).click();
	await phone.getByRole("button", { name: "Try an editable key tag" }).waitFor();
	await phone.goto(origin + "/chat");
	await phone.locator(".onboarding").waitFor();
	await chooseServer();
	await phone.getByLabel("Studio address").fill("javascript:alert(1)");
	await phone.getByRole("button", { name: "Open studio" }).click();
	await phone.getByText("Enter an address", { exact: false }).waitFor();

	await phone.getByRole("link",{name:"Log in"}).click();
	await fill(crypto.randomUUID());
	await phone.getByText("Check your username and password.").waitFor();
	await fill(password);
	await phone.waitForURL(origin+"/chat");
	assert.equal(await scope(),id);
	await openAccount();
	await phone.getByRole("link", { name: "Connect to your studio" }).click();
	await phone.getByRole("heading", { name: "Get started", exact: true }).waitFor();
	const studio = "https://studio.example.com/";
	await phone.route(studio, (route) => route.fulfill({ contentType: "text/html", body: "<h1>New chat in self-hosted studio</h1>" }));
	await chooseServer();
	await phone.getByLabel("Studio address").fill(studio);
	await phone.getByRole("button", { name: "Open studio" }).click();
	await phone.waitForURL(studio);
	await phone.getByRole("heading", { name: "New chat in self-hosted studio" }).waitFor();
	assert.equal((await fetch(origin+"/account/logout",{method:"POST", headers:{Origin:"https://example.com"}})).status,403);
	assert.deepEqual(errors,[]);
	await phone.close();
	console.log("Landing, STL geometry, signup, login, session isolation and logout passed");
}

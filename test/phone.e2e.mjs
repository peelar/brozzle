// The built web app over HTTPS at a pretend Tailscale address: scan the code, and the phone is signed in.
import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ownerCode } from "./access.ts";
import { fakeTailscale, HOST } from "./tailscale.ts";

const { chromium, devices } = createRequire(new URL("../web/package.json", import.meta.url))("playwright");

test("turn on the phone's address, scan the code and sign the phone out again", { timeout: 60000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "brozzle-phone-"));
	const tailscale = fakeTailscale(data, { TCP: { 443: {} } });
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { ...process.env, DATA_DIR: data, PORT: "0", BROZZLE_DESKTOP: "1", TAILSCALE: tailscale.command },
	});
	const [port] = await once(server, "message");
	const [key, cert] = ["key.pem", "cert.pem"].map((name) => join(data, name));
	execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=" + HOST, "-keyout", key, "-out", cert], {
		stdio: "ignore",
	});
	/** Tailscale answers 502 while the studio isn't running. */
	let stopped = false;
	const serve = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
		if (stopped) return res.writeHead(502).end();
		const passed = request({ host: "127.0.0.1", port, path: req.url, method: req.method, headers: req.headers }, (answer) => {
			res.writeHead(answer.statusCode, answer.headers);
			answer.pipe(res);
		});
		passed.on("error", () => res.destroy());
		res.on("close", () => passed.destroy());
		req.pipe(passed);
	}).listen(0, "127.0.0.1");
	await once(serve, "listening");
	const browser = await chromium.launch({
		args: ["--enable-unsafe-swiftshader", "--ignore-certificate-errors", `--host-resolver-rules=MAP ${HOST}:8443 127.0.0.1:${serve.address().port}`],
	});
	t.after(async () => {
		await browser.close();
		serve.closeAllConnections();
		serve.close();
		const exit = once(server, "exit");
		server.kill();
		await exit;
		rmSync(data, { recursive: true, force: true });
	});
	const shot = async (page, name) => {
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		if (process.env.PROOF) await page.screenshot({ path: join(process.env.PROOF, `phone-${name}.png`), animations: "disabled" });
	};
	const mac = await browser.newPage({ viewport: { width: 1280, height: 850 } });
	mac.setDefaultTimeout(8000);
	tailscale.write({ status: { BackendState: "Running", CertDomains: [] }, serve: tailscale.read().serve });
	await mac.goto(`http://127.0.0.1:${port}/login?next=/devices#code=${await ownerCode(server)}`);
	await mac.waitForURL(/\/devices$/);
	await mac.getByText("Turn on HTTPS certificates").waitFor();
	await shot(mac, "blocked");
	tailscale.write({ serve: tailscale.read().serve });
	await mac.getByRole("button", { name: "Check again" }).click();
	await mac.getByRole("button", { name: "Turn on" }).waitFor();
	await shot(mac, "off");
	await mac.getByRole("button", { name: "Turn on" }).click();
	await mac.getByRole("img", { name: /QR code/ }).waitFor();
	await shot(mac, "code");
	const link = await mac.locator("#login-link").textContent();

	const context = await browser.newContext({ ...devices["iPhone 15"], ignoreHTTPSErrors: true });
	const phone = await context.newPage();
	phone.setDefaultTimeout(8000);
	await phone.goto(new URL("/", link).href);
	await phone.getByRole("heading", { name: "Connect this browser" }).waitFor();
	await shot(phone, "before");
	await phone.goto("about:blank");
	await phone.goto(link);
	await phone.getByText("Step 1 of 2").waitFor();
	assert.ok(!phone.url().includes("#"));
	await shot(phone, "entered");
	// The phone joins the map, and the panel that connected it makes way for the map's own link.
	const signedIn = mac.getByRole("list", { name: /^Signed in to / });
	await signedIn.getByText("Safari · iPhone").waitFor();
	await signedIn.getByRole("link", { name: "Connect a device" }).waitFor();
	await mac.getByRole("heading", { name: "Connect a device" }).waitFor({ state: "detached" });
	await shot(mac, "connected");

	await phone.goto(new URL("/designs", link).href);
	await phone.getByRole("heading", { name: "Designs", level: 1 }).waitFor();

	// The computer can't be reached: the page says what to check instead of the browser's error, and the studio opens again after.
	assert.ok(await phone.evaluate(() => navigator.serviceWorker.ready.then(() => true)));
	const manifest = await phone.evaluate(async () => (await fetch("/manifest.json", { credentials: "omit" })).json());
	assert.equal(manifest.display, "standalone");
	stopped = true;
	await phone.reload();
	await phone.getByRole("heading", { name: "Your studio isn’t reachable" }).waitFor();
	await shot(phone, "unreachable");
	stopped = false;
	await context.setOffline(true);
	await phone.goto(new URL("/designs", link).href);
	await phone.getByRole("heading", { name: "Your studio isn’t reachable" }).waitFor();
	await context.setOffline(false);
	await phone.getByRole("link", { name: "Try again" }).click();
	await phone.locator("#app").waitFor({ state: "attached" });
	await mac.locator('[data-do="revoke"]').click();
	await signedIn.getByText("Safari · iPhone").waitFor({ state: "detached" });
	await phone.getByRole("heading", { name: "Connect this browser" }).waitFor({ timeout: 20000 });
	await phone.goto(link);
	await phone.getByText("This link was already used, or it expired").waitFor();
	await mac.getByRole("button", { name: "Turn off" }).click();
	await mac.getByRole("button", { name: "Turn on" }).waitFor();
	assert.deepEqual(tailscale.read().serve.Web, {});

	// Connect a device is one click: it turns the address on and shows the code, which signs in a computer as well.
	await mac.getByRole("link", { name: "Connect a device" }).click();
	await mac.waitForURL(/\/connect$/);
	await mac.getByRole("img", { name: /QR code/ }).waitFor();
	await shot(mac, "connect");
	assert.equal(Object.keys(tailscale.read().serve.Web).length, 1);
	const laptop = await (await browser.newContext({ viewport: { width: 1280, height: 850 }, ignoreHTTPSErrors: true })).newPage();
	laptop.setDefaultTimeout(8000);
	await laptop.goto(await mac.locator("#login-link").textContent());
	await laptop.getByText("Step 1 of 2").waitFor();
	await mac.getByText("Connected · Chrome · Linux").waitFor();
	// It says what Tailscale lacks and shows no code for an address that wouldn't answer.
	tailscale.write({ status: { BackendState: "Running", CertDomains: [] }, serve: tailscale.read().serve });
	await mac.reload();
	await mac.getByText("Turn on HTTPS certificates").waitFor();
	assert.equal(await mac.getByRole("img", { name: /QR code/ }).count(), 0);
});

// node verify/run.mjs path/to/brozzle_cad.js [chromium|webkit]
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { reference } from "./reference.mjs";
import { chromium, webkit } from "playwright";

const [, , modulePath, browserName = "chromium"] = process.argv;
const full = modulePath === "reference";
if ((!full && !modulePath?.endsWith(".js")) || !["chromium", "webkit"].includes(browserName)) {
	throw Error("Expected reference or the wasm-bindgen JS path and optionally chromium or webkit");
}
const serveWeb = full ? (await import("../../src/web.ts")).serveWeb : undefined;
const js = resolve(modulePath);
const wasm = js.replace(/\.js$/, "_bg.wasm");
const paths = new Map(full ? [] : [["/engine.js", js], ["/engine_bg.wasm", wasm]]);
for (const name of ["geometry.mjs", "engine.mjs"]) paths.set("/" + name, join(import.meta.dirname, name));
for (const name of ["plate.json", "block.sc", "block.stl", "block.step", "block.3mf"]) {
	paths.set("/" + name, join(import.meta.dirname, "fixtures", name));
}
paths.set("/block.stp", paths.get("/block.step"));
for (const path of paths.values()) statSync(path);
const browser = await ({ chromium, webkit })[browserName].launch(browserName === "chromium" ? { args: ["--enable-unsafe-swiftshader"] } : {});
const server = createServer((req, res) => {
	const pathName = new URL(req.url, "http://localhost").pathname;
	if (serveWeb && pathName.startsWith("/engines/")) return serveWeb(pathName, req, res);
	if (req.url === "/") return res.writeHead(200, { "Content-Type": "text/html" }).end("<!doctype html>");
	const path = paths.get(req.url);
	if (!path) return res.writeHead(404).end();
	const type = path.endsWith(".wasm") ? "application/wasm" : path.endsWith("js") ? "text/javascript" : "application/octet-stream";
	res.writeHead(200, { "Content-Type": type });
	createReadStream(path).pipe(res);
});
try {
	await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
	const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
	const crashes = [];
	page.on("pageerror", (e) => crashes.push(e.message));
	page.on("console", (msg) => { if (msg.type() === "error") console.error(msg.text().slice(0, 300)); });
	await page.goto("http://127.0.0.1:" + server.address().port);
	const result = full ? await reference(page) : await page.evaluate(() => new Promise((resolve, reject) => {
		const worker = new Worker("./engine.mjs", { type: "module" });
		const timeout = setTimeout(() => reject(Error("CAD worker timed out")), 120000);
		worker.onerror = (e) => reject(Error(e.message));
		worker.onmessage = ({ data }) => {
			clearTimeout(timeout);
			worker.terminate();
			resolve(data);
		};
	}));
	if (result.fatal) throw Error(result.fatal);
	const { errors, samples } = result;
	errors.push(...crashes);
	const times = {};
	if (samples.length !== 20) errors.push("Incomplete plate benchmark");
	else for (const key of ["edit", "export", "total"]) {
		const sorted = samples.map((s) => s[key]).sort((a, b) => a - b);
		times[key] = { median: (sorted[9] + sorted[10]) / 2, p95: sorted[18], max: sorted[19] };
	}
	if (!full && result.ready > 5000) errors.push("Worker startup exceeded 5 s");
	if (!full && times.total?.p95 > 250) errors.push("Edit + STL p95 exceeded 250 ms");
	console.log(JSON.stringify({ browserName, version: browser.version(), engine: full ? "reference" : "worker", wasmBytes: full ? undefined : statSync(wasm).size, times, ...result }, null, 2));
	if (errors.length) process.exitCode = 1;
} finally {
	await browser.close();
	server.close();
}

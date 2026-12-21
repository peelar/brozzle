import { once } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { sendFile } from "../src/web.ts";
import { verifyLanding } from "./verify.mjs";

const files = new Map();
for (const file of await readdir("dist")) files.set("/" + file, await readFile("dist/" + file));
const server = createServer((request, response) => {
	const path = request.url === "/" ? "/welcome.html" : request.url;
	if (!files.has(path)) return response.writeHead(404).end();
	sendFile(response, path, files.get(path), "no-store");
});
const browser = await chromium.launch();
try {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	await verifyLanding(browser, `http://127.0.0.1:${server.address().port}`);
} finally {
	server.close();
	await browser.close();
}

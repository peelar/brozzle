// A `tailscale` command that keeps its settings in a file, so no test changes the real ones.
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const HOST = "studio.example.ts.net";
/** `down` is Tailscale before it started, which answers nothing. */
export type Fake = {
	down?: boolean;
	status?: object;
	serve: { TCP?: Record<string, object>; Web?: Record<string, object>; AllowFunnel?: Record<string, boolean> };
};

export function fakeTailscale(folder: string, serve: Fake["serve"] = {}) {
	const state = join(folder, "tailscale.json");
	const command = join(folder, "tailscale");
	const write = (value: Fake) => writeFileSync(state, JSON.stringify(value));
	write({ serve });
	writeFileSync(
		command,
		`#!${process.execPath}
const fs = require("node:fs");
const file = ${JSON.stringify(state)};
const now = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
if (now.down) {
	console.error("failed to connect to local Tailscale service; is Tailscale running?");
	process.exit(1);
}
const port = args.map((arg) => /^--https=(\\d+)$/.exec(arg)?.[1]).find(Boolean);
if (args[0] === "status") console.log(JSON.stringify(now.status ?? { BackendState: "Running", CertDomains: ["${HOST}"] }));
else if (args[1] === "status") console.log(JSON.stringify(now.serve));
else if (args.at(-1) === "off") {
	delete now.serve.TCP[port];
	delete now.serve.Web["${HOST}:" + port];
} else {
	(now.serve.TCP ??= {})[port] = { HTTPS: true };
	(now.serve.Web ??= {})["${HOST}:" + port] = { Handlers: { "/": { Proxy: args.at(-1) } } };
}
fs.writeFileSync(file, JSON.stringify(now));
`,
	);
	chmodSync(command, 0o700);
	return { command, write, read: (): Fake => JSON.parse(readFileSync(state, "utf8")) };
}

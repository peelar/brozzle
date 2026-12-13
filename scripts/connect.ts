// Connects the studio to Bambuddy. Run it where the studio runs, as the same user: it asks for the address and the two
// keys, checks them without changing anything in Bambuddy, and keeps them in DATA_DIR where only that user can read them.
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { DATA_DIR } from "../src/auth.ts";
import { ACCESS_FILE, getAccess, useAccess } from "../src/bambuddy.ts";
import { inspectConnection } from "../src/connection.ts";
import { useApprover } from "../src/print-job.ts";

const set = ["BAMBUDDY_URL", "BAMBUDDY_KEY", "BAMBUDDY_APPROVER_KEY"].filter((name) => process.env[name]);
if (set.length) {
	console.error(`${set.join(" and ")} ${set.length === 1 ? "is" : "are"} set in the environment, which goes before what is entered here. Change ${set.length === 1 ? "it" : "them"} there, or remove ${set.length === 1 ? "it" : "them"} first.`);
	process.exit(1);
}

let isHidden = false;
const output = new Writable({
	write(chunk, _encoding, done) {
		if (!isHidden) process.stdout.write(chunk);
		done();
	},
});
const lines = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
const answers = lines[Symbol.asyncIterator]();
async function ask(question: string, hidden = false): Promise<string> {
	process.stdout.write(question);
	isHidden = hidden;
	const { value = "" } = await answers.next();
	isHidden = false;
	if (hidden) process.stdout.write("\n");
	return String(value).trim();
}

console.log(`In Bambuddy, first:
  1. Add the printer. Its access code stays in Bambuddy.
  2. Settings > Authentication: turn it on.
  3. Settings > API Keys > MCP server: turn on "Enable MCP endpoint".
  4. Make two users who are not admins, and an API key while signed in as each.
       agent      queues prints. Without queue:start_unreviewed and queue:update_all.
       approver   starts the ones you approve. With queue:update_all and printers:clear_plate.
     README.md lists every permission.
`);
const { url } = getAccess();
const next = {
	url: ((await ask(`Bambuddy's address [${url}]: `)) || url).replace(/\/+$/, ""),
	key: await ask("Key of the agent user (not shown): ", true),
	approverKey: await ask("Key of the approver user (not shown): ", true),
};
lines.close();
if (!/^https?:\/\//.test(next.url)) throw new Error("The address starts with http:// or https://");

useAccess(next);
useApprover(next.approverKey);
const { connection, client } = await inspectConnection();
await client?.close();
if (!client) {
	console.error(`\nNot saved. ${connection.problem ?? "Enter both keys."}`);
	process.exit(1);
}
mkdirSync(DATA_DIR, { recursive: true });
writeFileSync(`${ACCESS_FILE}.tmp`, JSON.stringify(next), { mode: 0o600 });
chmodSync(`${ACCESS_FILE}.tmp`, 0o600);
renameSync(`${ACCESS_FILE}.tmp`, ACCESS_FILE);
const names = connection.printers.map(({ name, model, state }) => `${name}${model ? ` (${model})` : ""}, ${state}`);
console.log(`\nConnected. ${names.length ? `Printers: ${names.join("; ")}.` : "Bambuddy has no printer yet."}`);
if (connection.slicer === false) console.log("Bambuddy's slicer is off, so the studio can't slice for printing. Turn it on under Settings > Workflow > Slicer & Pipelines.");
console.log(existsSync(`${DATA_DIR}/studio.sqlite`) ? "A running studio notices by itself, at once with Check again on its Connections page." : "Start the studio with npm start.");

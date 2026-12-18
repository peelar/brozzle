// Connects a workspace to printers, for `brozzle printer` and `npm run connect`. Runs where the studio runs, as the same
// user, with DATA_DIR set to the workspace: what is entered is checked without changing anything on the printer, and kept
// in DATA_DIR where only that user can read it.
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { DATA_DIR } from "../src/auth.ts";
import { getAccess } from "../src/bambuddy.ts";
import { inspectConnection } from "../src/connection.ts";
import { ACCESS_FILE, hasBambuddy, usePrinterSettings } from "../src/print-job.ts";
import { addPrinter, findPrinter, forgetPrinter, openProblems, savedPrinters } from "../src/printers.ts";
import { hasSlicer } from "../src/profiles.ts";

let isHidden = false;
let lines: ReturnType<typeof createInterface> | undefined;
let answers: AsyncIterator<string> | undefined;
/** Reads the answer from the terminal, or the next line of what was piped in. */
async function ask(question: string, hidden = false): Promise<string> {
	if (!lines) {
		const output = new Writable({
			write(chunk, _encoding, done) {
				if (!isHidden) process.stdout.write(chunk);
				done();
			},
		});
		lines = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
		answers = lines[Symbol.asyncIterator]();
	}
	process.stdout.write(question);
	isHidden = hidden;
	const { value = "" } = await answers!.next();
	isHidden = false;
	if (hidden) process.stdout.write("\n");
	return String(value).trim();
}

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}
const whatsNext = () =>
	existsSync(`${DATA_DIR}/studio.sqlite`) ? "A running studio notices by itself, at once with Check again on its Connections page." : "Start the studio.";
const sayWhatsNext = () => console.log(whatsNext());

/** What only the person at the printer can do. */
export const ON_THE_PRINTER = `On the printer's screen, under its network settings:
  1. Turn on LAN Only Mode, then Developer Mode. Without both, the printer takes no prints from the studio.
     Bambu's cloud and the Bambu Handy app don't reach the printer any more then.
  2. Note the IP address and the access code shown there.`;

export const isAddress = (host: string) => /^[\w.:-]+$/.test(host);

/** Finds the printer at this address. Throws what is wrong in words. */
export const identify = (host: string) =>
	findPrinter({ host }).catch((error: Error & { code?: string }) => {
		throw new Error(error.code ? "No Bambu Lab printer answers there." : `${error.message}.`);
	});

/** Connects the printer at this address, or enters its new address or code. Without a name it keeps the one it has, or is named after its model. */
export async function connectAt(host: string, code: string, name?: string) {
	const found = await identify(host);
	const known = savedPrinters().find(({ serial }) => serial === found.serial);
	const label = name || known?.name || found.model;
	const result = await addPrinter({ host, serial: found.serial, code }, label);
	if ("problem" in result) throw new Error(result.problem);
	const id = savedPrinters().find(({ serial }) => serial === found.serial)!.id;
	const notes = [
		...(hasBambuddy() ? ["The studio doesn't use Bambuddy while a printer is connected this way."] : []),
		...openProblems(result.status).map((problem) => `It can't print yet. ${problem}`),
		...(hasSlicer() ? [] : ["The studio has no slicer yet. Install it with npm run engines -- slicer."]),
		whatsNext(),
	];
	return { id, name: label, model: found.model, notes };
}

/** The printers the workspace has, without their access codes. */
export const printerList = () => savedPrinters().map(({ id, name, model, host }) => ({ id, name, model, host }));

/** Whether there was such a printer. */
export function removePrinter(id: number): boolean {
	if (!savedPrinters().some((printer) => printer.id === id)) return false;
	forgetPrinter(id);
	return true;
}

async function connectPrinter() {
	console.log(`${ON_THE_PRINTER}\n`);
	const host = await ask("IP address: ");
	if (!isAddress(host)) fail("That is no address.");
	const found = await identify(host).catch((error: Error) => fail(`\nNot saved. ${error.message}`));
	console.log(`Found a ${found.model}.`);
	const known = savedPrinters().find(({ serial }) => serial === found.serial);
	const code = await ask("Access code (not shown): ", true);
	const name = (await ask(`Its name in the studio [${known?.name ?? found.model}]: `)) || (known?.name ?? found.model);
	lines?.close();
	const { notes } = await connectAt(host, code, name).catch((error: Error) => fail(`\nNot saved. ${error.message}`));
	console.log(`\nConnected ${name}.`);
	for (const note of notes) console.log(note);
}

export async function connectBambuddy() {
	if (savedPrinters().length) fail("The studio has printers of its own, and doesn't use Bambuddy while it has. Remove them first: brozzle printer list");
	const set = ["BAMBUDDY_URL", "BAMBUDDY_KEY", "BAMBUDDY_APPROVER_KEY"].filter((name) => process.env[name]);
	if (set.length) {
		console.error(
			`${set.join(" and ")} ${set.length === 1 ? "is" : "are"} set in the environment, which goes before what is entered here. Change ${set.length === 1 ? "it" : "them"} there, or remove ${set.length === 1 ? "it" : "them"} first.`,
		);
		process.exit(1);
	}

	console.log(`In Bambuddy, first:
  1. Add the printer. Its access code stays in Bambuddy.
  2. Settings > Authentication: turn it on.
  3. Settings > API Keys > MCP server: turn on "Enable MCP endpoint".
  4. Make two users who are not admins, and an API key while signed in as each.
       agent      queues prints. Without queue:start_unreviewed and queue:update_all.
       approver   starts the ones you approve. With queue:update_all and printers:clear_plate.
     docs/printers.md lists every permission.
`);
	const { url } = getAccess();
	const next = {
		url: ((await ask(`Bambuddy's address [${url}]: `)) || url).replace(/\/+$/, ""),
		key: await ask("Key of the agent user (not shown): ", true),
		approverKey: await ask("Key of the approver user (not shown): ", true),
	};
	lines?.close();
	if (!/^https?:\/\//.test(next.url)) throw new Error("The address starts with http:// or https://");

	usePrinterSettings(next);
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
	if (connection.slicer === false)
		console.log("Bambuddy's slicer is off, so the studio can't slice for printing. Turn it on under Settings > Workflow > Slicer & Pipelines.");
	sayWhatsNext();
}

/** `node scripts/connect.ts [list | remove <id> | bambuddy]` with DATA_DIR set to a workspace, and `npm run connect`. */
export async function run([command, argument]: string[]) {
	if (command === undefined) await connectPrinter();
	else if (command === "bambuddy") await connectBambuddy();
	else if (command === "list") {
		for (const { id, name, model, host } of printerList()) console.log(`${id}  ${name} (${model}) at ${host}`);
		if (!printerList().length) console.log("No printer is connected directly.");
	} else if (command === "remove" && removePrinter(Number(argument))) console.log("Removed. A print it has running goes on.");
	else fail("Use: npm run connect -- <email> [list | remove <id> | bambuddy]");
	process.exit();
}
if (import.meta.main) await run(process.argv.slice(2));

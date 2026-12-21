#!/usr/bin/env node
// The `brozzle` command sets a studio up from a terminal, as t3code's `t3` does for T3 Code. It asks nothing: what it
// needs comes as arguments and flags, it says what is wrong when it fails, and --json prints what an agent reads.
// In Docker it runs in the studio's container (server/install.sh puts a `brozzle` on the host that runs it there). On a
// Mac it comes with the app, which `brozzle install` puts on PATH, and works on the app's own studio.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { renderUnicodeCompact } from "uqr";

const HELP = `Sets up a Brozzle studio from the terminal.

Usage: brozzle <command> [--json]

  status                     What is set up, and what is left to do and who does it
  pair                       A link and QR code that sign in one device or app within 10 minutes.
                             On a new studio it makes the owner's account
  import <file>              Moves in the studio a Mac exported, when this studio has no accounts yet.
                             The studio has to be stopped. With Docker, brozzle on the host does that
  printer add --host <ip> --code <access code> [--name <name>]
                             Connects a Bambu Lab printer, or enters its new address or access code
  printer list
  printer remove <id>

  --json                     Prints JSON, also {"error": "…"} when it fails

On a Mac, with the app:
  export [file]              Packs this Mac's studio, for brozzle import on another computer. The studio
                             stops for a moment if it runs. Default: ~/Downloads/brozzle-studio.tar.gz
  use <address | link>       Makes the Mac app use the studio at this HTTPS address, signing in with the
                             link brozzle pair made there
  use mac                    Makes it use this Mac's own studio again
  install                    Puts brozzle in ~/.local/bin, and that folder on PATH in ~/.zprofile.
                             The app does this when it first opens
`;

/** What the person or agent has to do differently. Printed without a stack. */
class Problem extends Error {}

const args = process.argv.slice(2);
const { values: flags, positionals } = (() => {
	try {
		return parseArgs({
			args,
			allowPositionals: true,
			options: {
				json: { type: "boolean" },
				help: { type: "boolean", short: "h" },
				host: { type: "string" },
				code: { type: "string" },
				name: { type: "string" },
			},
		});
	} catch (error) {
		const message = `${(error as Error).message}\nbrozzle --help lists the commands.`;
		if (args.includes("--json")) console.log(JSON.stringify({ error: message }));
		else console.error(message);
		process.exit(2);
	}
})();

function done(text: string, data: object): never {
	console.log(flags.json ? JSON.stringify(data, null, "\t") : text);
	process.exit(0);
}

const isMac = process.platform === "darwin";
/** Where the Mac app keeps its things, as Electron's userData for Brozzle. */
const APP_DATA = join(homedir(), "Library/Application Support/Brozzle");
/** The app this command came with. */
const HERE = import.meta.url.startsWith("file:///$bunfs/") ? dirname(realpathSync(process.execPath)) : import.meta.dirname;
const BUNDLE = /^(.+?\.app)\/Contents\/Resources\/studio\//.exec(`${HERE}/`)?.[1];
const LAUNCHER = "Contents/Resources/studio/bin/brozzle";
if (BUNDLE) process.env.DATA_DIR ??= join(APP_DATA, "studio");
const DATA = resolve(process.env.DATA_DIR ?? "data");

/** The Mac app's studio says which port it took. Others listen on PORT. */
function localPort(): number {
	const port = Number(readText(join(DATA, "port")));
	return Number.isInteger(port) && port > 0 ? port : Number(process.env.PORT ?? 8080);
}
const isDesktopStudio = () => existsSync(join(DATA, "port"));
const origin = () => process.env.ORIGIN ?? (isDesktopStudio() ? `http://127.0.0.1:${localPort()}` : `http://localhost:${localPort()}`);
const isLoopback = (url: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

function readText(file: string): string | undefined {
	try {
		return readFileSync(file, "utf8").trim();
	} catch {
		return undefined;
	}
}

/**
 * Whether the studio answers on this computer's port. The Mac app's studio runs only while the app has it open: its
 * port may belong to something else by then.
 */
async function isRunning() {
	if (BUNDLE) {
		const app = await askApp({ command: "status" }).catch(() => undefined);
		if (!app || app.uses || !existsSync(join(DATA, "port"))) return false;
	}
	return new Promise<boolean>((done) => {
		const ask = request(
			{
				host: "127.0.0.1",
				port: localPort(),
				path: "/api/health",
				headers: { host: new URL(origin()).host },
				signal: AbortSignal.timeout(3000),
			},
			async (response) => {
				if (response.statusCode !== 200) {
					response.resume();
					return done(false);
				}
				try {
					let body = "";
					for await (const chunk of response.setEncoding("utf8")) body += chunk;
					done(typeof JSON.parse(body)?.signedIn === "boolean");
				} catch {
					done(false);
				}
			},
		);
		ask.on("error", () => done(false));
		ask.end();
	});
}

/** Read without changing anything: a studio that never started has no database yet. */
function readAccounts() {
	const file = join(DATA, "accounts.sqlite");
	if (!existsSync(file)) return { users: [] as { id: string }[], sessions: 0, workspaceOf: () => undefined as string | undefined };
	const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
	const has = (table: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
	const users = has("user") ? (db.prepare("SELECT id FROM user ORDER BY createdAt").all() as { id: string }[]) : [];
	const sessions = has("session") ? Number(db.prepare("SELECT count(*) AS n FROM session WHERE expiresAt > ?").get(Date.now())!.n) : 0;
	return {
		users,
		sessions,
		workspaceOf: (owner: string) =>
			has("workspaces") ? (db.prepare("SELECT id FROM workspaces WHERE owner = ?").get(owner)?.id as string | undefined) : undefined,
	};
}

/** Points the printer and AI code at the owner's workspace. It reads DATA_DIR once, when it is first loaded. */
async function openWorkspace() {
	const { accounts, owner, root, workspaceFor } = await import("../src/accounts.ts");
	// A new studio gets its owner now.
	const id = await owner(await accounts(origin()));
	process.env.DATA_DIR = join(root, "workspaces", workspaceFor(id));
	return id;
}

/** How to get a link for a studio on another computer without this Mac's app. */
const otherWays = (studio: string) =>
	`To get a link another way: on a device signed in to ${studio}, choose Connect a device. Or, on the computer that runs it, run brozzle pair (~/brozzle/brozzle pair if brozzle isn't on PATH there).`;

async function pair() {
	if (BUNDLE) {
		// The app may use a studio on another computer. Its window, which is signed in there, makes the link.
		const reply = await askApp({ command: "pair" });
		const remote = reply ? reply.uses : readText(PREFERENCE) || null;
		if (remote) {
			if (!reply) throw new Problem(`Brozzle uses ${remote}, and isn't open. Open it (open -a Brozzle), then run brozzle pair again.\n${otherWays(remote)}`);
			if (reply.error === "signed-out")
				throw new Problem(`Brozzle isn't signed in to ${remote}. Sign it in with a link: brozzle use <link>.\n${otherWays(remote)}`);
			if (reply.error || !reply.link) throw new Problem(`${reply.error ?? "Brozzle made no link."}\n${otherWays(remote)}`);
			showLink(reply.link);
		}
	}
	if (!(await isRunning()))
		throw new Problem(
			BUNDLE || isDesktopStudio()
				? "This Mac’s studio isn’t running. Open Brozzle (open -a Brozzle), then run brozzle pair again."
				: "The studio isn’t running. Start it first: cd ~/brozzle && docker compose up -d, or bun run start from source.",
		);
	const id = await openWorkspace();
	const { loginCode } = await import("../src/accounts.ts");
	showLink(`${origin()}/login#code=${loginCode(id)}`);
}

function showLink(link: string): never {
	const local = isLoopback(new URL(link));
	done(
		`${renderUnicodeCompact(link)}\n\nOpen this link, or scan the code, within 10 minutes. It signs in one browser or app.\n${link}${
			local ? "\nOnly this computer reaches this address." : ""
		}`,
		{ link, expires: new Date(Date.now() + 10 * 60000).toISOString(), onlyThisComputer: local },
	);
}

async function importStudio(file?: string) {
	if (!file) throw new Problem("Say which file: brozzle import <the file brozzle export or the Mac app made>");
	if (!existsSync(file)) throw new Problem(`${file} isn't a file.`);
	if (await isRunning()) throw new Problem("The studio is running. Stop it first. With Docker, run brozzle import on the host, which does that.");
	// A studio someone uses already is never overwritten. One that only started up is.
	if (readAccounts().users.length) throw new Problem(`The studio in ${DATA} has accounts already. Import into a new one.`);
	mkdirSync(DATA, { recursive: true, mode: 0o700 });
	for (const name of ["accounts.sqlite", "accounts.sqlite-wal", "accounts.sqlite-shm", "session-secret"]) rmSync(join(DATA, name), { force: true });
	execFileSync("tar", ["-xzf", resolve(file), "-C", DATA, "--no-same-owner"], { stdio: ["ignore", "ignore", "inherit"] });
	// The Mac's own port and Tailscale address don't apply here.
	for (const name of ["port", "phone.json"]) rmSync(join(DATA, name), { force: true });
	done(`Moved the studio into ${DATA}. Start the studio, then sign in with brozzle pair.`, { imported: DATA });
}

async function printer(action?: string, argument?: string) {
	const usage = "Use brozzle printer add --host <ip> --code <access code> [--name <name>], list or remove <id>.";
	if (!["add", "list", "remove"].includes(action ?? "")) throw new Problem(usage);
	const { host, code, name } = flags;
	if (action === "add" && (!host || !code)) {
		const { ON_THE_PRINTER } = await import("./connect.ts");
		throw new Problem(`A person has to do this first.\n${ON_THE_PRINTER}\nThen run: brozzle printer add --host <IP address> --code <access code>`);
	}
	await openWorkspace();
	const { connectAt, isAddress, printerList, removePrinter } = await import("./connect.ts");
	if (action === "list") {
		const printers = printerList();
		done(
			printers.length ? printers.map(({ id, name, model, host }) => `${id}  ${name} (${model}) at ${host}`).join("\n") : "No printer is connected directly.",
			{ printers },
		);
	}
	if (action === "remove") {
		if (!removePrinter(Number(argument))) throw new Problem(`There is no printer ${argument ?? ""}. brozzle printer list shows their ids.`);
		done("Removed. A print it has running goes on.", { removed: Number(argument) });
	}
	if (!isAddress(host!)) throw new Problem(`${host} is no address.`);
	const added = await connectAt(host!, code!, name).catch((error: Error) => {
		throw new Problem(`Not saved. ${error.message}`);
	});
	done([`Connected ${added.name}, printer ${added.id}.`, ...added.notes].join("\n"), added);
}

// The Mac app. It listens on a socket only its user can open, and works on its files itself when it runs.

const SOCKET = join(APP_DATA, "cli.sock");
const PREFERENCE = join(APP_DATA, "studio-url");
type Reply = { error?: string; uses?: string | null; window?: "studio" | "setup" | "none"; file?: string; link?: string };

/** Asks the running app. Undefined when it isn't running. */
const askApp = (question: object) =>
	new Promise<Reply | undefined>((done, fail) => {
		let answer = "";
		const socket = connect(SOCKET, () => socket.end(JSON.stringify(question)));
		socket.setEncoding("utf8");
		socket.on("data", (chunk) => (answer += chunk));
		socket.on("end", () => done(JSON.parse(answer) as Reply));
		socket.on("error", (error: NodeJS.ErrnoException) => (["ENOENT", "ECONNREFUSED"].includes(error.code ?? "") ? done(undefined) : fail(error)));
	});

function needsMac() {
	if (!isMac) throw new Problem("This command is for the Mac app. Run it on the Mac.");
}

/** As the app checks an address: HTTPS, or HTTP on this Mac, and either the studio's root or a sign-in link from it. */
function studioAddress(address: string): URL {
	const url = URL.parse(address);
	const link = url?.pathname === "/login" && /^#code=[\w-]+$/.test(url.hash) && !url.search;
	if (url && !url.username && !url.password && (url.href === `${url.origin}/` || link)) {
		if (url.protocol === "https:" || (isLoopback(url) && url.protocol === "http:")) return url;
	}
	throw new Problem("Enter the studio’s HTTPS address, or the sign-in link brozzle pair showed there.");
}

async function use(target?: string) {
	needsMac();
	if (!target) throw new Problem("Say which studio: brozzle use <HTTPS address or sign-in link>, or brozzle use mac.");
	const isOwn = target === "mac";
	const studio = isOwn ? undefined : studioAddress(target);
	const reply = await askApp({ command: "use", address: isOwn ? null : target });
	if (reply?.error) throw new Problem(reply.error);
	if (reply) done(`Brozzle uses ${studio ? studio.origin : "this Mac’s studio"} now.`, { uses: studio?.origin ?? null, app: "running" });
	// The app isn't running. It reads the choice when it opens.
	if (!studio) {
		rmSync(PREFERENCE, { force: true });
		done("Brozzle uses this Mac’s studio when it opens.", { uses: null, app: "closed" });
	}
	try {
		const health = await fetch(new URL("/api/health", studio), { redirect: "error", signal: AbortSignal.timeout(8000) });
		if (!health.ok || typeof ((await health.json()) as { signedIn?: unknown })?.signedIn !== "boolean") throw new Error("Not a studio");
	} catch {
		throw new Problem(`Brozzle couldn’t reach a self-hosted studio at ${studio.origin}. Check the address, and that this Mac is on Tailscale.`);
	}
	mkdirSync(APP_DATA, { recursive: true });
	writeFileSync(`${PREFERENCE}.${process.pid}.tmp`, studio.origin, { mode: 0o600 });
	renameSync(`${PREFERENCE}.${process.pid}.tmp`, PREFERENCE);
	const isLink = studio.pathname === "/login";
	// A sign-in link works only for 10 minutes, so the app opens now and uses it.
	if (isLink && BUNDLE) {
		spawn("open", ["-a", BUNDLE, "--args", `--studio=${target}`], { stdio: "ignore", detached: true }).unref();
		done(`Opened Brozzle on ${studio.origin}. It signs in with the link.`, { uses: studio.origin, app: "opened" });
	}
	done(`Brozzle uses ${studio.origin} when it opens.${isLink ? " Open it with the link to sign in: open -a Brozzle --args --studio=<link>" : ""}`, {
		uses: studio.origin,
		app: "closed",
	});
}

async function exportStudio(to = join(homedir(), "Downloads/brozzle-studio.tar.gz")) {
	needsMac();
	const file = resolve(to);
	if (existsSync(file)) throw new Problem(`${file} exists already. Move it away, or name another file.`);
	if (!existsSync(dirname(file))) throw new Problem(`There is no folder ${dirname(file)}.`);
	const reply = await askApp({ command: "export", file });
	if (reply?.error) throw new Problem(reply.error);
	if (!reply) {
		// The app isn't running, and so neither is its studio.
		const studio = join(APP_DATA, "studio");
		if (!existsSync(join(studio, "accounts.sqlite"))) throw new Problem("This Mac has no studio to export yet.");
		execFileSync("/usr/bin/tar", ["-czf", file, "-C", studio, "."], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
		chmodSync(file, 0o600);
	}
	done(
		`Exported this Mac’s studio to ${file}. It holds the printers’ access codes and the AI sign-in: keep it private.
Copy it to the computer that will run the studio, and run there:
  curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/server/install.sh | sh -s -- ${file.split("/").pop()}
or, where Brozzle runs already, brozzle import ${file.split("/").pop()}`,
		{ file },
	);
}

/** Where this brozzle came from: a link into a Brozzle app's bundle, or something else. */
function isOurs(path: string) {
	try {
		return realpathSync(path).endsWith(`.app/${LAUNCHER}`);
	} catch {
		return false;
	}
}

const PATH_LINE = 'export PATH="$HOME/.local/bin:$PATH"';

/**
 * Like t3's install: a link in ~/.local/bin, replacing only a link of ours, and the folder on PATH in ~/.zprofile.
 * It leaves a different brozzle on PATH alone, so that it never runs another one than the person had.
 */
function install() {
	needsMac();
	if (!BUNDLE) throw new Problem(`Run the brozzle that comes with the app: /Applications/Brozzle.app/${LAUNCHER} install`);
	const folder = join(homedir(), ".local/bin");
	const link = join(folder, "brozzle");
	const entries = (process.env.PATH ?? "")
		.split(":")
		.map((entry) => entry.replace(/\/+$/, ""))
		.filter(Boolean);
	const other = [link, ...entries.map((entry) => join(entry, "brozzle"))].find((path) => existsSync(path) || isLink(path));
	if (other && !isOurs(other)) throw new Problem(`Another brozzle is at ${other}. Remove it, then run this again.`);
	mkdirSync(folder, { recursive: true });
	rmSync(link, { force: true });
	symlinkSync(join(BUNDLE, LAUNCHER), link);

	const onPath = entries.includes(folder);
	const profile = join(homedir(), ".zprofile");
	const isZsh = basename(userInfo().shell ?? "") === "zsh";
	const hasLine = (readText(profile) ?? "").split("\n").some((line) => line.trim() === PATH_LINE);
	const added = !onPath && isZsh && !hasLine;
	// The newline first keeps the line out of a last line that has none.
	if (added) appendFileSync(profile, `\n# Added by Brozzle, for the brozzle command\n${PATH_LINE}\n`);
	const next = onPath
		? ""
		: isZsh
			? `\n${added ? `Added ${folder} to PATH in ${profile}.` : `${profile} puts ${folder} on PATH.`} Open a new terminal to run brozzle.`
			: `\n${folder} isn't on your PATH. Add this line to your shell's startup file:\n  ${PATH_LINE}`;
	done(`Installed brozzle at ${link}.${next}`, { path: link, onPath, profile: added ? profile : null });
}

function isLink(path: string) {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}

async function status() {
	const running = await isRunning();
	const { users, sessions, workspaceOf } = readAccounts();
	const owner = users[0];
	const workspace = owner && workspaceOf(owner.id);
	if (workspace) process.env.DATA_DIR = join(DATA, "workspaces", workspace);
	const { ON_THE_PRINTER, printerList } = await import("./connect.ts");
	const { FileCredentialStore } = await import("../src/auth.ts");
	const printers = workspace ? printerList() : [];
	const hasAi = !!workspace && (await new FileCredentialStore().list()).length > 0;
	const hasSlicer = (await import("../src/profiles.ts")).hasSlicer();
	const cad = BUNDLE ? join(BUNDLE, "Contents/Resources/studio/solidcraft/solidcraft-cli") : (process.env.SOLIDCRAFT ?? "solidcraft-cli");
	const hasCad = spawnSync(cad, ["--version"], { timeout: 10000 }).status === 0;

	const app = isMac ? await askApp({ command: "status" }).catch(() => undefined) : undefined;
	const uses = app ? (app.uses ?? null) : readText(PREFERENCE) || null;
	const command = isMac ? join(homedir(), ".local/bin/brozzle") : undefined;
	const mac = isMac
		? { app: app ? "running" : "closed", window: app?.window ?? null, uses, command: command && existsSync(command) ? command : null }
		: undefined;

	const address = origin();
	/** The Mac app's own studio, which the app starts and signs in to by itself. */
	const isOwn = !!BUNDLE || isDesktopStudio();
	const next: { who: "agent" | "person"; step: string }[] = [];
	if (uses) next.push({ who: "agent", step: `The Mac app uses the studio at ${uses}. Run brozzle status on that computer for what is left there.` });
	else {
		if (isOwn && (app?.window === "setup" || (!app && !existsSync(DATA))))
			next.push({
				who: "agent",
				step: "Choose where the studio runs: brozzle use mac for this Mac, or brozzle use <sign-in link> for a studio on another computer, where brozzle pair makes the link.",
			});
		else if (!running)
			next.push({
				who: "agent",
				step: isOwn
					? "Open Brozzle (open -a Brozzle), which starts this Mac’s studio."
					: "Start the studio: cd ~/brozzle && docker compose up -d, or npm start from source.",
			});
		if (!isOwn && isLoopback(new URL(address)))
			next.push({
				who: "person",
				step: "Only this computer reaches the studio. Sign this computer in to Tailscale (tailscale up) and turn on HTTPS certificates at https://login.tailscale.com/admin/dns, then run server/install.sh again.",
			});
		if (!isOwn && (!users.length || !sessions))
			next.push({ who: "agent", step: "Sign in a device or the Mac app: brozzle pair, then brozzle use <link> on the Mac." });
		if (!hasAi)
			next.push({
				who: "person",
				step: "For built-in chat, connect a provider in Settings → Agents. If you use your own agent, create a key in Settings → MCP instead.",
			});
		if (!printers.length) next.push({ who: "person", step: `${ON_THE_PRINTER}\nThen: brozzle printer add --host <IP address> --code <access code>` });
		if (!hasSlicer) next.push({ who: "agent", step: "Install the slicer: npm run engines -- slicer" });
		if (!hasCad)
			next.push({
				who: "agent",
				step: BUNDLE
					? "Reinstall Brozzle: its bundled SolidCraft CLI could not run."
					: "Install solidcraft-cli 0.63.0 for the designer to model, or set SOLIDCRAFT to its path.",
			});
	}

	// Which studio brozzle pair makes a link for, and whether it can now.
	const remote = BUNDLE ? uses : null;
	const pairing = remote
		? { studio: remote, through: "mac-app", ready: app?.window === "studio" }
		: { studio: address, through: "this-computer", ready: running };
	const data = {
		studio: { dataDir: DATA, origin: address, running, accounts: users.length, signedIn: sessions },
		pair: pairing,
		workspace: owner ? { printers, ai: hasAi } : null,
		slicer: hasSlicer,
		cad: hasCad,
		...(mac ? { mac } : {}),
		next,
	};
	const lines = [
		`Studio     ${DATA}, at ${address}, ${running ? "running" : "not running"}`,
		`Accounts   ${users.length || "none yet"}${users.length ? `, ${sessions} device${sessions === 1 ? "" : "s"} signed in` : ""}`,
		`AI         ${hasAi ? "connected" : "not connected"}`,
		`Printers   ${printers.length ? printers.map(({ id, name, model }) => `${id} ${name} (${model})`).join(", ") : "none"}`,
		`Slicer     ${hasSlicer ? "installed" : "missing"}`,
		`CAD        ${hasCad ? "installed" : "missing"}`,
		`Pair       links for ${pairing.studio}${remote ? ", through the Mac app" : ""}${pairing.ready ? "" : remote ? ", once Brozzle shows it" : ", once it runs"}`,
		...(mac ? [`Mac app    ${mac.app}, uses ${uses ?? "this Mac’s studio"}`, `Command    ${mac.command ?? "not on PATH. Run brozzle install"}`] : []),
		...(next.length
			? ["", "Left to do:", ...next.map(({ who, step }) => `  ${who === "person" ? "[a person] " : ""}${step}`)]
			: ["", "Nothing left to set up."]),
	];
	done(lines.join("\n"), data);
}

const [command, ...rest] = positionals;
try {
	if (flags.help || !command || command === "help") {
		const missing = !command && !flags.help;
		console.log(missing && flags.json ? JSON.stringify({ error: "Say which command. brozzle --help lists them." }) : HELP);
		process.exit(missing ? 2 : 0);
	}
	if (command === "status") await status();
	else if (command === "pair") await pair();
	else if (command === "import") await importStudio(rest[0]);
	else if (command === "printer") await printer(rest[0], rest[1]);
	else if (command === "export") await exportStudio(rest[0]);
	else if (command === "use") await use(rest[0]);
	else if (command === "install") install();
	else throw new Problem(`There is no command ${command}. brozzle --help lists them.`);
} catch (error) {
	const message = (error as Error).message;
	if (flags.json) console.log(JSON.stringify({ error: message }));
	else console.error(message);
	process.exit(1);
}

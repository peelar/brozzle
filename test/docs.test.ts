// The docs repeat some facts that live in code. Each copy is checked against its source here, so a change to one fails until the other follows.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { it } from "node:test";

const read = (path: string) => readFileSync(path, "utf8");
const docs = execFileSync("git", ["ls-files", "*.md"], { encoding: "utf8" }).split("\n").filter(Boolean);
const sources = (folder: string) =>
	readdirSync(folder, { recursive: true, encoding: "utf8" })
		.filter((name) => /\.[cm]?[jt]s$/.test(name))
		.map((name) => ({ name: join(folder, name), text: read(join(folder, name)) }));

/** Read by the server but not settings: the system's own, the processes' own, and timings and keys only tests change. */
const unlisted = new Set([
	"PATH",
	"HOME",
	"TMPDIR",
	"BROZZLE_DESKTOP",
	"WORKSPACE_SOCKET",
	"POLL_MS",
	"CONFIRM_MS",
	"APPROVAL_VALID_MS",
	"SILENCE_MS",
	"WATCH_EARLY_MS",
	"WATCH_MS",
	// The workspace process never gets these; a person saves the keys with `npm run connect`.
	"BAMBUDDY_URL",
	"BAMBUDDY_KEY",
	"BAMBUDDY_APPROVER_KEY",
]);

it("docs/settings.md lists every setting the studio reads, with the default the code has", () => {
	const rows = new Map<string, string>();
	for (const line of read("docs/settings.md").split("\n")) {
		const [name, fallback] = line.split("|").slice(1);
		for (const [, variable] of name?.matchAll(/`([A-Z][A-Z0-9_]+)`/g) ?? []) rows.set(variable!, fallback!);
	}
	const used = new Map<string, string | undefined>();
	for (const { text } of [...sources("src"), ...sources("web/src")]) {
		for (const [, name, quoted, number] of text.matchAll(/(?:process|import\.meta)\.env\.([A-Z][A-Z0-9_]+)(?:\s*(?:\?\?|\|\|)\s*(?:"([^"]*)"|(\d[\d_]*)\b))?/g))
			used.set(name!, quoted ?? number?.replaceAll("_", "") ?? used.get(name!));
		for (const [, names] of text.matchAll(/const \{([^}]*)\} = process\.env/g))
			for (const [, name] of names!.matchAll(/([A-Z][A-Z0-9_]+)/g)) if (!used.has(name!)) used.set(name!, undefined);
	}
	for (const [name, fallback] of used) {
		if (unlisted.has(name)) continue;
		assert.ok(rows.has(name), `${name} is read but not in docs/settings.md`);
		if (fallback) assert.ok(rows.get(name)!.includes(fallback), `docs/settings.md gives ${name} another default than ${fallback}`);
	}
	for (const name of rows.keys()) assert.ok(used.has(name), `docs/settings.md lists ${name}, which nothing reads`);
});

it("links between the docs, and from the app to them, lead somewhere", () => {
	const slug = (heading: string) =>
		heading
			.toLowerCase()
			.replace(/[^\p{L}\p{N}\s-]/gu, "")
			.trim()
			.replace(/\s/g, "-");
	const anchors = (file: string) => [...read(file).matchAll(/^#+ (.+)$/gm)].map(([, heading]) => slug(heading!));
	const links = docs.flatMap((file) =>
		[...read(file).matchAll(/\]\(([^)\s]+)\)/g)].filter(([, to]) => !/^[a-z]+:/.test(to!)).map(([, to]) => ({ from: file, to: to! })),
	);
	for (const { name, text } of [...sources("src"), ...sources("web/src"), ...sources("desktop")])
		for (const [, to] of text.matchAll(/github\.com\/peelar\/brozzle\/blob\/main\/([\w/.#-]+)/g)) links.push({ from: name, to: `/${to}` });
	for (const { from, to } of links) {
		const [path, anchor] = to.split("#");
		const target = !path ? from : path.startsWith("/") ? path.slice(1) : join(dirname(from), path);
		assert.ok(existsSync(target), `${from} links to ${to}, which doesn't exist`);
		if (anchor) assert.ok(anchors(target).includes(anchor), `${from} links to ${to}, which has no such heading`);
	}
});

it("the docs name only Settings tabs that exist", () => {
	const tabs = [...read("web/src/settings.ts").matchAll(/^\t\w+: "([^"]+)",$/gm)].map(([, label]) => label);
	assert.ok(tabs.length > 3);
	for (const file of docs)
		for (const [path] of read(file).matchAll(/\*\*Settings( → [^*→]+)+\*\*/g)) {
			const [tab, section] = path.slice(2, -2).split(" → ").slice(1);
			assert.ok(tabs.includes(tab!) && !tabs.includes(section!), `${file} names ${path}, but the tabs are ${tabs.join(", ")}`);
		}
});

it("every copy of an engine's version agrees with src/engines.json", () => {
	const engines = JSON.parse(read("src/engines.json")) as Record<string, { name: string; version: string; license: string }>;
	const solidcraft = engines.solidcraft!.version;
	assert.match(read("Dockerfile"), new RegExp(`^ARG SOLIDCRAFT=${solidcraft}$`, "m"));
	assert.match(read("desktop/package-studio.sh"), new RegExp(`solidcraft-cli-${solidcraft}-`));
	assert.match(read("cad/Cargo.toml"), new RegExp(`^version = "${solidcraft}"$`, "m"));
	for (const file of docs)
		for (const [, version] of read(file).matchAll(/(?:SolidCraft(?:\]\([^)]*\))?|`solidcraft-cli`) (\d+\.\d+\.\d+)/g))
			assert.equal(version, solidcraft, `${file} names SolidCraft ${version}`);
	const engineDocs = read("docs/engines.md");
	for (const { version, license } of Object.values(engines)) {
		assert.ok(engineDocs.toLowerCase().includes(version.toLowerCase()), `docs/engines.md doesn't name version ${version}`);
		for (const part of license.replace(/-only/g, "").split(/ OR | AND /))
			assert.match(engineDocs, new RegExp(`(?<![\\w-])${part.replaceAll(".", "\\.")}(?![\\w-])`), `docs/engines.md doesn't name ${part}`);
	}
});

it("the Bambuddy that the docs, the agent and the tests name is one version, with the permissions the code asks for", () => {
	const version = /ghcr\.io\/maziggy\/bambuddy:(\d+\.\d+\.\d+)/.exec(read("test/bambuddy.ts"))![1];
	const printers = read("docs/printers.md");
	assert.match(printers, new RegExp(`\\[Bambuddy\\]\\([^)]*\\) ${version}\\.`));
	assert.match(read("src/agent.ts"), new RegExp(`Version ${version} does`));

	const row = (user: string) => [...new RegExp(`^\\| ${user} \\| (.*) \\|$`, "m").exec(printers)![1]!.matchAll(/`([\w:]+)`/g)].map(([, p]) => p);
	const lists = [...read("test/bambuddy.ts").matchAll(/makeKey\(\s*"[^"]+",\s*\[([^\]]*)\]/g)].map(([, list]) =>
		[...list!.matchAll(/"([\w:]+)"/g)].map(([, p]) => p),
	);
	assert.deepEqual(row("Agent"), lists[0]);
	assert.deepEqual(row("Approver"), lists[1]);
	const connection = read("src/connection.ts");
	const constant = (name: string) => [...new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(connection)![1]!.matchAll(/"([\w:]+)"/g)].map(([, p]) => p);
	for (const permission of constant("AGENT_NEEDS")) assert.ok(row("Agent").includes(permission), `the Agent row lacks ${permission}`);
	assert.deepEqual(row("Approver"), constant("APPROVER_NEEDS"));
	const refused = /refuses an agent key that may start prints: (.*)$/m.exec(printers)![1]!;
	assert.deepEqual(
		[...refused.matchAll(/`([\w:]+)`/g)].map(([, p]) => p),
		constant("STARTS_PRINTS"),
	);
});

it("every link to the Mac app's download names the asset the release publishes", () => {
	const asset = /export const assetName = "([^"]+)"/.exec(read("desktop/update.mjs"))![1];
	const files = execFileSync("git", ["grep", "-l", "brozzle-macos-"], { encoding: "utf8" }).split("\n").filter(Boolean);
	assert.ok(files.length > 3);
	for (const file of files) for (const [name] of read(file).matchAll(/brozzle-macos-[\w-]+\.zip/g)) assert.equal(name, asset, `${file} names ${name}`);
});

// Keeping the Claude Code that Brozzle installed current. Downloads come from a stand-in for Anthropic's server.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { canInstallClaude, installClaude, updateClaude } from "../src/claude-install.ts";

/** The real 2.1.358 manifest and Anthropic's signature of it. */
const manifest = Buffer.from(
	"ewogICJ2ZXJzaW9uIjogIjIuMS4zNTgiLAogICJtYW5pZmVzdFNpZ25hdHVyZUVuZm9yY2VtZW50IjogImZsYWciLAogICJyb2xsYmFja0luZGV4IjogMSwKICAiY29tbWl0IjogImY2ZDcwOTdhZTlhODYxNmMwMTE5MTEyOTk3YzQxMGJiMTJhMDg2ZGMiLAogICJidWlsZERhdGUiOiAiMjAyNi0xMi0yNFQwMjowNzozNloiLAogICJwbGF0Zm9ybXMiOiB7CiAgICAiZGFyd2luLWFybTY0IjogewogICAgICAiYmluYXJ5IjogImNsYXVkZSIsCiAgICAgICJjaGVja3N1bSI6ICI4MmMwOTQ3ZTI1OGYyOGNjODUzMWQ2ZDM3ZmIzNjdmMDZmMjczMWM5YmMwNjM2OGE1NDAzODI1MGMzNGI4ZDg5IiwKICAgICAgInNpemUiOiAzMzk3NDMzMTIKICAgIH0sCiAgICAiZGFyd2luLXg2NCI6IHsKICAgICAgImJpbmFyeSI6ICJjbGF1ZGUiLAogICAgICAiY2hlY2tzdW0iOiAiZWVjYzg2YWQ1MzcyZTk0MjAzMTE1OTc5OGJkNmEzN2QyNjUyYTU3ZmM3NTBmYWJkZTk1NDY5ZWU3MjMxMDg3MCIsCiAgICAgICJzaXplIjogMzE4MjQ3OTUyCiAgICB9LAogICAgImxpbnV4LWFybTY0IjogewogICAgICAiYmluYXJ5IjogImNsYXVkZSIsCiAgICAgICJjaGVja3N1bSI6ICI4ZTI4Mjk4ZTY4OWY4NGI4ZmJlNjZmMDllY2Y5YWNhZGU2MDFhNTAzODNhMmJmNDYzMWJiMzNkZDFjMjFjNDAxIiwKICAgICAgInNpemUiOiAzNTA2NzY1NTIKICAgIH0sCiAgICAibGludXgteDY0IjogewogICAgICAiYmluYXJ5IjogImNsYXVkZSIsCiAgICAgICJjaGVja3N1bSI6ICJiNDg2NzQwNmJiZjQwNTNlNjI3ZDQ2NmE0NmRkZTA4YjUwOTk2MmU0ZjBjZDI0MGRlZWZjMDhlZDQ0MDYxN2Q1IiwKICAgICAgInNpemUiOiAzMjY0NjAwODAKICAgIH0sCiAgICAibGludXgtYXJtNjQtbXVzbCI6IHsKICAgICAgImJpbmFyeSI6ICJjbGF1ZGUiLAogICAgICAiY2hlY2tzdW0iOiAiYTIyMzBkMGY1NWYyNzg2MWFiMzMzZWQwOGY2Y2E3OGI5OTVlNjdlNzgzNGU0ZGUwZjE5YzA3YzNmOTA5YWU5NiIsCiAgICAgICJzaXplIjogMzQxOTk2NTY4CiAgICB9LAogICAgImxpbnV4LXg2NC1tdXNsIjogewogICAgICAiYmluYXJ5IjogImNsYXVkZSIsCiAgICAgICJjaGVja3N1bSI6ICJlZjRjNTc0YTkwYjFjZmUxMjhjZDM5ZjRhNjA3NTY3ZmFkMTAzMTJlMTMwZGI2NDA1N2U5YTYwZWQzYzRjM2FjIiwKICAgICAgInNpemUiOiAzMTcxMDEyNjQKICAgIH0sCiAgICAid2luMzIteDY0IjogewogICAgICAiYmluYXJ5IjogImNsYXVkZS5leGUiLAogICAgICAiY2hlY2tzdW0iOiAiM2FhOWRhNjM2MmJhOTM0YjJmZDA5NjQxNTkxOGFhYjgyODFhYThjOWQwZmQwMzM0MTQ3N2RlOWZiZmFmNTQ1NCIsCiAgICAgICJzaXplIjogMzI4NTQwODMyCiAgICB9LAogICAgIndpbjMyLWFybTY0IjogewogICAgICAiYmluYXJ5IjogImNsYXVkZS5leGUiLAogICAgICAiY2hlY2tzdW0iOiAiYmM5NjAyZGEyNjgyNjgwYTIxZmRkNjQ1MmM0YWJmOTk1NTFkMWNiMmIxMTk0MDFhNzM5Yzg3YjZmYjM3MGMxZSIsCiAgICAgICJzaXplIjogMzQ4ODg3MjAwCiAgICB9CiAgfSwKICAic2RrQ29tcGF0IjogewogICAgInRlc3RlZFdyYXBwZXJWZXJzaW9ucyI6IFsKICAgICAgIjAuMy4zMjQiLAogICAgICAiMC4zLjMyNSIsCiAgICAgICIwLjMuMzI2IiwKICAgICAgIjAuMy4zMjciLAogICAgICAiMC4zLjMyOCIsCiAgICAgICIwLjMuMzI5IiwKICAgICAgIjAuMy4zMzAiLAogICAgICAiMC4zLjMzMSIsCiAgICAgICIwLjMuMzMyIiwKICAgICAgIjAuMy4zMzMiLAogICAgICAiMC4zLjMzNCIsCiAgICAgICIwLjMuMzM1IiwKICAgICAgIjAuMy4zMzYiLAogICAgICAiMC4zLjMzNyIsCiAgICAgICIwLjMuMzM5IiwKICAgICAgIjAuMy4zNDAiLAogICAgICAiMC4zLjM0MSIsCiAgICAgICIwLjMuMzQ1IiwKICAgICAgIjAuMy4zNDYiLAogICAgICAiMC4zLjM0NyIsCiAgICAgICIwLjMuMzQ4IiwKICAgICAgIjAuMy4zNDkiLAogICAgICAiMC4zLjM1MCIsCiAgICAgICIwLjMuMzUxIiwKICAgICAgIjAuMy4zNTIiLAogICAgICAiMC4zLjM1MyIsCiAgICAgICIwLjMuMzU0IiwKICAgICAgIjAuMy4zNTUiLAogICAgICAiMC4zLjM1NiIsCiAgICAgICIwLjMuMzU3IgogICAgXSwKICAgICJoYXJuZXNzU2NoZW1hIjogMQogIH0KfQo=",
	"base64",
).toString();
const signature = `-----BEGIN PGP SIGNATURE-----

iQIzBAABCgAdFiEEMd3eJN36tnn0LXvSuqkp/xp+ys4FAmssgFUACgkQuqkp/xp+
ys5k4Q/8D2IuFoR4sgXmVbuOrFMlzwOG/1qRt7e6JwyDqQDtjqj7rdO0eKpqgkG4
jaxs+dpgRzvgQ3/qs78ODQgO1UuKP3tUjkrLet/YhCbNvpgyuiidIzMH61fRVDA4
fsQK325mpHE+QxNVrqyvVezOL7mRtlopkctv5yagSFz2apCUZ33dbe64ReR6dkIu
wrRdftHTEle6u4ht80u2xAxZMNHf1fn0l1/tRU8dds8pC456fblXlJDmNe35uf5A
fC3/AdhYrSucV6YPrrrOrFxzGzG6tqT3G9bumjZ+uS7XchNid2kP3rEJrfQAwAMG
0nFOh9X4PQBo9G8s9igdTBRJhQj7LY/D73tc+64844XPmaidfwEtSj/ik3VXsaxs
uz6rTp4ptI7u9+ASFwnwE9z63xmGAErgU5N5Ywgyd2lBc3DECeFhzsxfPua/Eh1B
6QEh3S8OYxrKTcRPGCsCawhUcE8uL+ME3w25yJCGq+r8Tq4ypCkuCXhkdyKWoPgK
d27Wrn+dYoaCi0OSE9jJ5GJcsYzkoJ9NV5sXzVq0qW6DUCjt9TRTZpC7CDiguctB
PcDfmif/tTvooxZMinozpgM0wulSmRMWG6WNYlHSsjcgpKSSSuWtn/lE9bp3FM0W
5X1W967iHmw+GT6dPjQXV+WGby2J32IfAaIOh3KgMNr/ujfpGCE=
=0Shj
-----END PGP SIGNATURE-----
`;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const release = (text: string) => ({ version: "9.9.9", size: text.length, checksum: sha256(text) });
const works = async () => true;

function studio(t: TestContext) {
	const bin = mkdtempSync(join(tmpdir(), "claude-update-"));
	t.after(() => rmSync(bin, { recursive: true, force: true }));
	const claude = join(bin, "claude");
	const note = join(bin, "note");
	return { bin, claude, note, read: () => readFileSync(claude, "utf8"), files: () => readdirSync(bin).sort() };
}
function serve(t: TestContext, files: Record<string, string>) {
	const asked: string[] = [];
	t.mock.method(globalThis, "fetch", async (url: string) => {
		const name = url.split("/").at(-1)!;
		asked.push(name);
		return name in files ? new Response(files[name]) : new Response("", { status: 404 });
	});
	return asked;
}

test("an update replaces only the copy Brozzle installed, and goes on doing so", async (t) => {
	const { claude, note, read, files } = studio(t);
	writeFileSync(claude, "one");
	const asked = serve(t, { claude: "two" });
	await updateClaude(claude, note, works, async () => release("two"));
	assert.equal(read(), "one", "a copy without a note is someone else's");
	writeFileSync(note, sha256("one"));
	await updateClaude(claude, note, works, async () => release("two"));
	assert.equal(read(), "two");
	await updateClaude(claude, note, works, async () => release("two"));
	assert.deepEqual(asked, ["claude"], "a current copy downloads nothing");
	t.mock.restoreAll();
	serve(t, { claude: "three" });
	await updateClaude(claude, note, works, async () => release("three"));
	assert.equal(read(), "three");
	assert.deepEqual(files(), ["claude", "note"]);

	rmSync(claude);
	writeFileSync(claude + "-own", "three");
	symlinkSync(claude + "-own", claude);
	await updateClaude(claude, note, works, async () => release("four"));
	assert.equal(read(), "three", "a link belongs to Anthropic's installer");
});

test("a failed update leaves the working copy in place", async (t) => {
	const { claude, note, read, files } = studio(t);
	writeFileSync(claude, "one");
	writeFileSync(note, sha256("one"));
	const asked = serve(t, { claude: "bad" });
	await assert.rejects(
		updateClaude(claude, note, works, async () => release("two")),
		/did not match/,
	);
	const broken = async () => false;
	await assert.rejects(
		updateClaude(claude, note, broken, async () => release("bad")),
		/doesn't work here/,
	);
	await updateClaude(claude, note, broken, async () => release("bad"));
	assert.equal(asked.length, 2, "a release that doesn't work is downloaded once");
	assert.equal(read(), "one");
	assert.deepEqual(files(), ["claude", "note"]);

	// Someone installs their own while the download runs.
	const replace = async () => {
		rmSync(claude);
		writeFileSync(claude, "their own");
		return true;
	};
	t.mock.restoreAll();
	serve(t, { claude: "two" });
	await updateClaude(claude, note, replace, async () => release("two"));
	assert.equal(read(), "their own");
});

test("only a manifest signed by Anthropic is trusted", { skip: !canInstallClaude }, async (t) => {
	const { claude, note, files } = studio(t);
	const install = () => installClaude(claude, note, () => {});
	const good = { latest: "2.1.358\n", "manifest.json": manifest, "manifest.json.sig": signature };
	serve(t, { ...good, claude: "not Claude" });
	await assert.rejects(install, /did not match the release manifest/, "the signature holds, the file doesn't");
	for (const [change, error] of [
		[{ "manifest.json": manifest.replace(/"size": ?\d/, '"size": 1') }, /isn't signed/],
		[{ "manifest.json.sig": "" }, /isn't signed/],
		[{ latest: "2.1.400" }, /another version/],
		[{ latest: "<html>" }, /unknown/],
	] as const) {
		t.mock.restoreAll();
		serve(t, { ...good, ...change, claude: "not Claude" });
		await assert.rejects(install, error);
	}
	assert.deepEqual(files(), []);
});

// Moves in a studio that the Mac app exported (Studio → Export This Mac’s Studio…), with its designs, chats, projects, printers and
// memories, into a new studio's DATA_DIR. Stop the studio first:
//   npm run import -- brozzle-studio.tar.gz
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [file] = process.argv.slice(2);
if (!file || !existsSync(file)) throw new Error("Use npm run import -- <the file the Mac app exported>");
const root = resolve(process.env.DATA_DIR ?? "data");
const accounts = join(root, "accounts.sqlite");
// A studio someone uses already is never overwritten. One that only started up is.
if (existsSync(accounts)) {
	const db = new DatabaseSync(accounts, { readOnly: true });
	const used = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'user'").get() && db.prepare("SELECT 1 FROM user LIMIT 1").get();
	db.close();
	if (used) throw new Error(`The studio in ${root} has accounts already. Import into a new one.`);
}
mkdirSync(root, { recursive: true, mode: 0o700 });
for (const name of ["accounts.sqlite", "accounts.sqlite-wal", "accounts.sqlite-shm", "session-secret"]) rmSync(join(root, name), { force: true });
execFileSync("tar", ["-xzf", resolve(file), "-C", root, "--no-same-owner"], { stdio: "inherit" });
// The Mac's own port and Tailscale address don't apply here.
for (const name of ["port", "phone.json"]) rmSync(join(root, name), { force: true });
console.log(`Moved the studio into ${root}. Sign in with npm run access -- pair once it runs.`);

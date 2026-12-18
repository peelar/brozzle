// npm run connect -- <email>              add a printer, or enter its new address or access code
// npm run connect -- <email> list
// npm run connect -- <email> remove <id>
// npm run connect -- <email> bambuddy     print through Bambuddy instead
// `brozzle printer` does the same without asking.
import { join } from "node:path";
import { db, root, workspaceFor } from "../src/accounts.ts";

const [email, ...rest] = process.argv.slice(2);
if (!email) throw new Error("Use npm run connect -- <account email> [list|remove <id>|bambuddy]");
const user = db.prepare("SELECT id FROM user WHERE email = ?").get(email.toLowerCase());
if (!user) throw new Error("Unknown Brozzle account");
process.env.DATA_DIR = join(root, "workspaces", workspaceFor(String(user.id)));
await (await import("./connect.ts")).run(rest);

import { join } from "node:path";
import { db, root, workspaceFor } from "../src/accounts.ts";

const [email] = process.argv.splice(2, 1);
if (!email) throw new Error("Use npm run connect -- <account email> [list|remove <id>|bambuddy]");
const user = db.prepare("SELECT id FROM user WHERE email = ?").get(email.toLowerCase());
if (!user) throw new Error("Unknown Brozzle account");
process.env.DATA_DIR = join(root, "workspaces", workspaceFor(String(user.id)));
await import("./connect.ts");

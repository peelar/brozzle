// npm run connect                  add a printer, or enter its new address or access code
// npm run connect -- list
// npm run connect -- remove <id>
// npm run connect -- bambuddy      print through Bambuddy instead
// `brozzle printer` does the same without asking.
import { join } from "node:path";
import { accounts, owner, root, workspaceFor } from "../src/accounts.ts";

// The owner's workspace, made now on a studio no device has paired with yet.
const id = await owner(await accounts(process.env.ORIGIN ?? "http://localhost:8080"));
process.env.DATA_DIR = join(root, "workspaces", workspaceFor(id));
await (await import("./connect.ts")).run(process.argv.slice(2));

import { accounts, db, invite, workspaceFor } from "../src/accounts.ts";

const [command, email] = process.argv.slice(2);
if (command === "invite") console.log(invite());
else if (email && (command === "recover" || command === "workspace")) {
	const api = await accounts(process.env.ORIGIN ?? "http://localhost:8080", (token) => console.log(token));
	const user = db.prepare("SELECT id FROM user WHERE email = ?").get(email.toLowerCase());
	if (!user) throw new Error("Unknown Brozzle account");
	if (command === "recover") await api.requestPasswordReset({ body: { email } });
	else console.log(workspaceFor(String(user.id)));
} else throw new Error("Use invite, recover <email> or workspace <email>");

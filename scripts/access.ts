import { sendCode } from "../src/mail.ts";
import { accounts, db, digest, invite, workspaceFor } from "../src/accounts.ts";

const [command, email] = process.argv.slice(2);
if (command === "invite" && email) {
	const origin = process.env.ORIGIN;
	if (!origin || new URL(origin).origin !== origin || !origin.startsWith("https://")) throw new Error("Set ORIGIN to your studio’s HTTPS origin.");
	if (!/^[^\s@,<>]+@[^\s@,<>]+$/.test(email)) throw new Error("Enter one email address.");
	const code = invite();
	try {
		await sendCode(origin, email.toLowerCase(), "invite", code);
		console.log("Invitation accepted by Cloudflare.");
	} catch {
		db.prepare("DELETE FROM invitations WHERE digest = ?").run(digest(code));
		throw new Error("Invitation cancelled. Check the studio mail settings and Cloudflare Email Sending.");
	}
} else if (command === "invite") console.log(invite());
else if (email && (command === "recover" || command === "workspace")) {
	const api = await accounts(process.env.ORIGIN ?? "http://localhost:8080", (token) => console.log(token));
	const user = db.prepare("SELECT id FROM user WHERE email = ?").get(email.toLowerCase());
	if (!user) throw new Error("Unknown Brozzle account");
	if (command === "recover") await api.requestPasswordReset({ body: { email } });
	else console.log(workspaceFor(String(user.id)));
} else throw new Error("Use invite [email], recover <email> or workspace <email>");

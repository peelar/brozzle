import { sendCode } from "../src/mail.ts";
import { renderUnicodeCompact } from "uqr";
import { accounts, db, digest, invite, loginCode, owner, workspaceFor } from "../src/accounts.ts";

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
else if (command === "pair") {
	// Signs one browser in as the studio's first account, made now when there is none, as the Mac app does. Like t3code's `t3 pair`.
	const origin = process.env.ORIGIN ?? "http://localhost:8080";
	const link = `${origin}/login#code=${loginCode(await owner(await accounts(origin)))}`;
	console.log(`${renderUnicodeCompact(link)}\n\nOpen this link, or scan the code, within 10 minutes. It signs in one browser or app.\n${link}`);
} else if (email && (command === "recover" || command === "workspace")) {
	const api = await accounts(process.env.ORIGIN ?? "http://localhost:8080", (token) => console.log(token));
	const user = db.prepare("SELECT id FROM user WHERE email = ?").get(email.toLowerCase());
	if (!user) throw new Error("Unknown Brozzle account");
	if (command === "recover") await api.requestPasswordReset({ body: { email } });
	else console.log(workspaceFor(String(user.id)));
} else throw new Error("Use pair, invite [email], recover <email> or workspace <email>");

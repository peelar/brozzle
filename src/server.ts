import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { accounts, db, digest, dropCodes, firstUser, hasPassword, loginCode, owner, redeem, root, workspaceFor } from "./accounts.ts";
import { mailEnabled, sendCode } from "./mail.ts";
import { forward, resume, shutdown } from "./gateway.ts";
import { PAGE, serveWeb } from "./web.ts";
import { dictate, prepareSpeech, speechAvailable } from "./speech.ts";
import { shares } from "./shares.ts";
import { phoneAddress, Refusal } from "./tailscale.ts";
import { renderSVG } from "uqr";

const desktop = process.env.BROZZLE_DESKTOP === "1" && !!process.send;
const port = Number(process.env.PORT ?? 8080);
let origin = process.env.ORIGIN ?? `http://localhost:${port}`;
type Address = { origin: string; api: Awaited<ReturnType<typeof accounts>> };
/** Where the studio answers, by host: the address it was started for, and the one for phones. A sign-in belongs to one of them. */
const addresses = new Map<string, Address>();
let home: Address;
/** None for a studio that has an HTTPS address of its own. */
let phone: ReturnType<typeof phoneAddress> | undefined;
let phoneOrigin: string | undefined;
async function setPhone(next: string | undefined) {
	const before = phoneOrigin;
	if (next === before) return;
	phoneOrigin = next;
	if (before) addresses.delete(new URL(before).host);
	if (!next) return;
	const address = { origin: next, api: await accounts(next) };
	if (phoneOrigin === next) addresses.set(new URL(next).host, address);
}
/** The address another device can open. A studio behind HTTPS already has one. */
const reachable = () => phone ? phoneOrigin : home.origin;
const attempts = new Map<string, number>();
setInterval(() => attempts.clear(), 60000).unref();
const sent = new Map<string, number>();
function limited(key: string) {
	const now = Date.now();
	for (const [id, at] of sent) if (now - at >= 60000) sent.delete(id);
	if (sent.has(key)) return true;
	sent.set(key, now);
	return false;
}
// Better Auth catches errors from its delivery hook. Send here so Settings can report a rejected message.
async function verifyAddress({ origin, api }: Address, email: string) {
	const code = await api.createVerificationOTP({ body: { email, type: "email-verification" } });
	await sendCode(origin, email, "verify", code);
}
const mailFailure = () => console.error("Could not send account email. Check Cloudflare Email Sending and the studio mail settings.");
const activeAgents = new Map<ServerResponse, string>();
const streams = new Map<ServerResponse, { id: string; headers: Headers; api: Address["api"] }>();
async function checkStreams() {
	for (const [res, stream] of streams) {
		// Only a request the browser answers can renew its sign-in, since the renewed cookie goes back with it.
		const session = await stream.api.getSession({ headers: stream.headers, query: { disableRefresh: true } }).catch(() => null);
		if (session?.session.id !== stream.id) res.end();
	}
}
setInterval(() => void checkStreams(), 15000).unref();

function json(res: ServerResponse, value: unknown, status = 200) {
	res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
}
function error(res: ServerResponse, status: number, message: string) {
	json(res, { error: message }, status);
}
async function page(res: ServerResponse) {
	res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": PAGE });
	res.end(await readFile(new URL("portal.html", import.meta.url)));
}
async function handle(req: IncomingMessage, res: ServerResponse) {
	res.setHeader("cache-control", "private, no-store");
	res.setHeader("referrer-policy", "no-referrer");
	res.setHeader("x-content-type-options", "nosniff");
	if (!home) return error(res, 503, "Starting");
	const address = addresses.get(req.headers.host ?? "");
	if (!address) return error(res, 403, "Unexpected studio host");
	const { origin, api } = address;
	const url = new URL(req.url!, origin);
	const path = url.pathname;
	const post = req.method === "POST";
	if (url.origin !== origin || path.startsWith("//")) return error(res, 403, "Unexpected studio host");
	if (!post && req.method !== "GET") return error(res, 405, "Use GET or POST");
	if (post && req.headers.origin !== origin && (path !== "/mcp" || req.headers.origin !== undefined)) return error(res, 403, "Unexpected origin");
	// A browser opens the MCP settings page at /mcp. A client's stream request still learns that only POST works.
	if (path === "/mcp" && (post || req.headers.authorization || req.headers.accept?.includes("text/event-stream"))) {
		if (!post) return error(res, 405, "Use POST");
		if (Number(req.headers["content-length"]) > 1024 * 1024) return error(res, 413, "Request too large");
		const key = /^Bearer ([\w-]{16,256})$/.exec(req.headers.authorization ?? "")?.[1];
		const v = key && (await api.verifyApiKey({ body: { key } }));
		if (!v || !v.valid || !v.key || !v.key.permissions?.studio?.includes("model")) return error(res, 401, "Invalid or expired agent key");
		activeAgents.set(res, v.key.id);
		res.once("close", () => activeAgents.delete(res));
		return forward(req, res, origin, workspaceFor(v.key.referenceId), "", {
			id: v.key.id,
			name: v.key.name ?? "Agent",
			print: v.key.permissions.studio.includes("print"),
			workspace: v.key.permissions.studio.includes("workspace"),
		});
	}
	if (req.headers.authorization) return error(res, 403, "Agent keys only work on /mcp");
	if (!post && path === "/api/health") return json(res, { signedIn: false, ...(speechAvailable() && { dictation: "cohere" }) });
	if (!post && path === "/portal.css")
		return res.writeHead(200, { "content-type": "text/css" }).end(await readFile(new URL("portal.css", import.meta.url)));
	if (!post && path === "/portal.js")
		return res.writeHead(200, { "content-type": "text/javascript" }).end(await readFile(new URL("portal.js", import.meta.url)));
	// A phone asks for what adds the studio to its home screen, and for the page it shows when the computer can't be reached, without its sign-in.
	if (!post && (path.startsWith("/assets/") || path.startsWith("/engines/") || ["/icon.svg", "/icon-180.png", "/manifest.json", "/sw.js", "/offline.html"].includes(path)))
		return serveWeb(path, req, res);

	const headers = new Headers({ cookie: req.headers.cookie ?? "", origin });
	// A sign-in in use is renewed once a day, and the browser keeps it for as long again.
	const { response: session, headers: renewed } = await api.getSession({ headers, returnHeaders: true });
	for (const cookie of renewed.getSetCookie()) res.appendHeader("set-cookie", cookie);
	const user = session?.user;
	const workspace = user && workspaceFor(user.id);
	if (!post && path === "/access")
		return json(res, {
			mail: mailEnabled,
			verified: !!user?.emailVerified,
			name: user?.name,
			email: user?.email,
			workspace,
			// The Mac app's own window signs itself in, so signing it out does nothing.
			app: desktop && /Electron\//.test(req.headers["user-agent"] ?? ""),
			password: !!user && hasPassword(user.id),
			// A studio made by the Mac app has no passwords at all, so a login form would only mislead.
			passwords: !db.prepare("SELECT 1 FROM user LIMIT 1").get() || !!db.prepare("SELECT 1 FROM account WHERE password IS NOT NULL LIMIT 1").get(),
			open: process.env.OPEN_REGISTRATION === "1" && !!db.prepare("SELECT id FROM user LIMIT 1").get(),
		});
	if (post && path.startsWith("/access/")) {
		const from = req.socket.remoteAddress ?? "";
		const count = (attempts.get(from) ?? 0) + 1;
		attempts.set(from, count);
		if (count > 40) return error(res, 429, "Wait a minute and try again.");
		if (Number(req.headers["content-length"] ?? Infinity) > 8192) return error(res, 413, "Request too large");
		let raw = "";
		req.setEncoding("utf8");
		for await (const chunk of req) raw += chunk;
		const data = JSON.parse(raw);
		const email = String(data.email ?? "")
			.trim()
			.toLowerCase();
		const password = String(data.password ?? "");
		if (path === "/access/signup" || path === "/access/login") {
			const signup = path.endsWith("signup");
			const required = signup && (process.env.OPEN_REGISTRATION !== "1" || !db.prepare("SELECT id FROM user LIMIT 1").get());
			const code = digest(String(data.code ?? "").trim());
			if (required && !db.prepare("DELETE FROM invitations WHERE digest=? AND expires>?").run(code, Date.now()).changes)
				return error(res, 403, "Enter a valid invitation from the studio host.");
			try {
				const result = signup
					? await api.signUpEmail({ body: { email, password, name: String(data.name || email.split("@")[0]).slice(0, 80) }, returnHeaders: true })
					: await api.signInEmail({ body: { email, password }, returnHeaders: true });
				if (signup && mailEnabled) void api.sendVerificationOTP({ body: { email, type: "email-verification" } }).catch(mailFailure);
				res.setHeader("set-cookie", result.headers.getSetCookie());
				return json(res, { workspace: workspaceFor(result.response.user.id) });
			} catch {
				if (required) db.prepare("INSERT OR IGNORE INTO invitations VALUES (?,?)").run(code, Date.now() + 600000);
				return error(
					res,
					400,
					signup ? "Couldn’t create account. Check the email and use at least 12 password characters." : "Check your email and password.",
				);
			}
		}
		if (path === "/access/use-code") {
			const account = redeem(String(data.code ?? ""));
			if (!account) return error(res, 403, "This code was used or ran out. Make a new one.");
			const { headers: set } = await api.openSession({ body: { owner: account }, headers: new Headers({ "user-agent": req.headers["user-agent"] ?? "" }), returnHeaders: true });
			res.setHeader("set-cookie", set.getSetCookie());
			return json(res, {});
		}
		if (mailEnabled && path === "/access/forgot") {
			// Return the same response without waiting for the provider or revealing membership.
			if (email.length <= 254 && db.prepare("SELECT 1 FROM user WHERE email = ? AND emailVerified = 1").get(email) && !limited("recover:" + email))
				void api.requestPasswordReset({ body: { email } }).catch(mailFailure);
			return json(res, {});
		}
		if (path === "/access/reset") {
			await api.resetPassword({ body: { token: String(data.code), newPassword: password } });
			await checkStreams();
			return json(res, {});
		}
		if (!session || !user) return error(res, 401, "Sign in first.");
		switch (path) {
			case "/access/send-verification":
				if (!mailEnabled || user.emailVerified) return error(res, 400, "Email verification is unavailable.");
				if (limited("verify:" + user.id)) return error(res, 429, "Wait a minute before requesting another code.");
				try {
					await verifyAddress(address, user.email);
				} catch {
					mailFailure();
					return error(res, 502, "Couldn’t send the code. Contact your studio host.");
				}
				break;
			case "/access/verify":
				if (!mailEnabled || user.emailVerified) return error(res, 400, "Email verification is unavailable.");
				try {
					await api.verifyEmailOTP({ body: { email: user.email, otp: String(data.code ?? "").trim() } });
				} catch {
					return error(res, 400, "Invalid or expired verification code. Request a new code.");
				}
				break;
			case "/access/logout": {
				dropCodes(user.id);
				const result = await api.signOut({ headers, returnHeaders: true });
				res.setHeader("set-cookie", result.headers.getSetCookie());
				break;
			}
			case "/access/password":
				await api.changePassword({ headers, body: { currentPassword: String(data.current), newPassword: password, revokeOtherSessions: false } });
				await api.revokeSessions({ headers });
				dropCodes(user.id);
				break;
			case "/access/revoke": {
				const match = (await api.listSessions({ headers })).find((s) => s.id === data.id);
				if (!match) return error(res, 404, "Session not found");
				await api.revokeSession({ headers, body: { token: match.token } });
				dropCodes(user.id);
				break;
			}
			case "/access/phone": {
				if (!phone || user.id !== firstUser()) return error(res, 403, "Only the owner can change this.");
				try {
					await (data.on ? phone.turnOn() : phone.turnOff());
				} catch (failure) {
					return error(res, 502, failure instanceof Refusal ? failure.message : "Tailscale didn’t answer. Check that it’s connected and try again.");
				}
				// The first visit makes Tailscale fetch a certificate, which takes a while. It shouldn't be the phone's.
				if (data.on && phoneOrigin) void fetch(phoneOrigin + "/api/health").catch(() => {});
				return json(res, {});
			}
			case "/access/new-code": {
				const to = reachable();
				if (!to) return error(res, 400, "This studio has no address for other devices yet.");
				const link = `${to}/login#code=${loginCode(user.id)}`;
				return json(res, { link, qr: renderSVG(link) });
			}
			case "/access/key": {
				const days = Number(data.days ?? 0);
				if (![0, 1, 30, 90].includes(days) || typeof data.name !== "string" || !data.name.trim()) return error(res, 400, "Check the name and expiry.");
				const expiresIn = days * 86400;
				const key = await api.createApiKey({
					body: {
						userId: user.id,
						name: String(data.name).trim().slice(0, 32),
						permissions: { studio: ["model", ...(data.print ? ["print"] : []), ...(data.workspace === true || data.workspace === "on" ? ["workspace"] : [])] },
						...(expiresIn ? { expiresIn } : {}),
					},
				});
				return json(res, { key: key.key });
			}
			case "/access/remove-key":
				await api.deleteApiKey({ headers, body: { keyId: String(data.id) } });
				for (const [response, id] of activeAgents) if (id === data.id) response.destroy();
				break;
			default:
				return error(res, 404, "Unknown account action");
		}
		await checkStreams();
		return json(res, {});
	}
	if (path.startsWith("/shared/") || path === "/links") return shares(req, res, url, workspace, json, origin);
	if (!post && (path === "/login" || /^\/s\/[\w-]+$/.test(path))) return page(res);
	if (!session || !workspace) {
		if (post || path.startsWith("/api/") || path === "/settings") return error(res, 401, "Sign in first.");
		return res.writeHead(302, { location: "/login?next=" + encodeURIComponent(path + url.search) }).end();
	}
	if (post && path === "/api/dictation") return dictate(req, res);
	if (!post && path === "/settings") {
		const keys = await api.listApiKeys({ headers, query: { limit: 100 } });
		return json(res, {
			keys: keys.apiKeys.map(({ id, name, expiresAt, lastRequest, permissions }) => ({ id, name, expiresAt, lastRequest, permissions })),
			sessions: (await api.listSessions({ headers })).map(({ id, createdAt, userAgent }) => ({
				id,
				createdAt,
				userAgent,
				current: session.session.id === id,
			})),
		});
	}
	if (!post && path === "/phone") {
		// Only the owner changes what this computer shares.
		const tailscale = phone && user!.id === firstUser() ? await phone.refresh().catch(() => "signed-out") : undefined;
		return json(res, { address: reachable(), tailscale });
	}
	if (!post && path === "/welcome") return res.writeHead(302, { location: "/" }).end();
	if (!post && /^\/prints\/[a-f0-9-]{36}$/.test(path)) return page(res);
	if (path.startsWith("/api/")) {
		if (path === "/api/events") {
			streams.set(res, { headers, id: session.session.id, api });
			res.once("close", () => streams.delete(res));
		}
		return forward(req, res, origin, workspace, session.session.id);
	}
	if (post) return error(res, 404, "Not found");
	return serveWeb(path, req, res, workspace, hasPassword(session.user.id));
}

const server = createServer(
	(req, res) =>
		void handle(req, res).catch(() => {
			if (res.headersSent) res.end();
			else error(res, 400, "Couldn’t complete that request. Check the details and try again.");
		}),
);
server.once("listening", async () => {
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Missing address");
	if (desktop) origin = `http://127.0.0.1:${address.port}`;
	const url = new URL(origin);
	if (url.origin !== origin || (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
		throw new Error("Set ORIGIN to an HTTPS origin or loopback HTTP address.");
	home = { origin, api: await accounts(origin) };
	addresses.set(url.host, home);
	if (url.protocol === "http:") phone = phoneAddress(root, `http://127.0.0.1:${address.port}`, (next) => void setPhone(next));
	resume(origin);
	void prepareSpeech();
	if (desktop) {
		// The app's window is the owner's. It asks for a code whenever the window has no session.
		process.on("message", (message) => {
			if (message !== "login-code") return;
			void owner(home.api).then(loginCode).catch((error) => (console.error(error), null)).then((code) => process.send!({ code }));
		});
		process.send!(address.port);
	} else console.log("Listening on " + origin);
});
if (desktop)
	server.once("error", (e: NodeJS.ErrnoException) => {
		if (e.code !== "EADDRINUSE" || !port) throw e;
		server.listen(0, "127.0.0.1");
	});
server.listen(port, desktop ? "127.0.0.1" : (process.env.HOST ?? "127.0.0.1"));
let closing = false;
async function close() {
	if (closing) return;
	closing = true;
	server.close();
	await shutdown();
	process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM", "disconnect"] as const) process.once(signal, close);

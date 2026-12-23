import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { accounts, dropCodes, firstUser, loginCode, owner, redeem, root, workspaceFor } from "./accounts.ts";
import { closeDiagnostics, diagnose, diagnosticsEnabled } from "./diagnostics.ts";
import { ask, forward, resume, shutdown } from "./gateway.ts";
import { MAX_UPLOAD } from "./portable.ts";
import { PAGE, serveWeb } from "./web.ts";
import { phoneModel } from "./phone-speech.ts";
import { dictate, prepareDictation, prepareSpeech, speechAvailable } from "./speech.ts";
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
const reachable = () => (phone ? phoneOrigin : home.origin);
/**
 * The computer's name, as t3code labels a host: the Mac's own name, else its name in Tailscale, else the address it was given.
 * In Docker the hostname is the container's, so it comes last.
 */
const computer = new Promise<string>((done) => {
	const given = URL.parse(process.env.ORIGIN ?? "")?.hostname;
	const named = /^([\w-]+)\.[\w-]+\.ts\.net$/.exec(given ?? "")?.[1] ?? (given && !["localhost", "127.0.0.1", "[::1]"].includes(given) ? given : undefined);
	const host = () => hostname().replace(/\.local$/, "");
	if (process.platform !== "darwin") return done(named ?? host());
	execFile("/usr/sbin/scutil", ["--get", "ComputerName"], { timeout: 3000 }, (_, name) => done(name?.trim() || named || host()));
});
/** Where this studio runs, for a device to tell whether it is that computer. */
async function whereabouts(address: Address) {
	const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(address.origin).hostname);
	return { mac: desktop, here: loopback, name: await computer, address: new URL(reachable() ?? address.origin).host };
}
const attempts = new Map<string, number>();
setInterval(() => attempts.clear(), 60000).unref();
const activeAgents = new Map<ServerResponse, string>();
let lastRecovery = -Infinity;
const streams = new Map<ServerResponse, { id: string; headers: Headers; api: Address["api"] }>();
async function checkStreams() {
	for (const [res, stream] of streams) {
		// Only a request the browser answers can renew its sign-in, since the renewed cookie goes back with it.
		const session = await stream.api.getSession({ headers: stream.headers, query: { disableRefresh: true } }).catch(() => null);
		if (session?.session.id !== stream.id) res.end();
	}
}
setInterval(() => void checkStreams(), 15000).unref();

/** A device that signs out gets no more notifications, which can show its studio's prints, and its unfinished Claude sign-in ends. */
async function endDevice(session: string, origin: string, user: string) {
	const workspace = workspaceFor(user);
	if (workspace) await ask(workspace, origin, "/api/session-ended", { session }).catch(() => console.error("Couldn’t clean up after a signed-out device."));
}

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
	// An MCP client sends a design file to the single-use URL upload_url gave it, with its own key.
	const upload = /^\/mcp\/uploads\/[a-f0-9-]{36}$/.test(path);
	// Node's requestTimeout counts the whole body, so it is off. An upload may take as long as it keeps moving;
	// every other request still has five minutes to arrive.
	if (upload) req.setTimeout(60_000, () => req.destroy());
	else {
		const late = setTimeout(() => !req.complete && req.destroy(), 300_000).unref();
		req.once("close", () => clearTimeout(late));
	}
	if (!post && req.method !== "GET" && !(upload && req.method === "PUT")) return error(res, 405, "Use GET or POST");
	if (post && req.headers.origin !== origin && (path !== "/mcp" || req.headers.origin !== undefined)) return error(res, 403, "Unexpected origin");
	// Classify the device here. Neither the user agent nor the studio's address goes to PostHog.
	const mobile = diagnosticsEnabled && /Android|iPhone|iPad|iPod|Mobile/i.test(req.headers["user-agent"] ?? "");
	const stage =
		post && path === "/access/use-code" ? "pairing" : path === "/settings" ? "devices_failed" : path === "/api/events" ? "stream_failed" : undefined;
	if (mobile && stage) {
		const started = performance.now();
		res.once("finish", () => {
			if (stage === "pairing" || res.statusCode >= 400)
				diagnose({ event: "mobile.connectivity", stage, status: res.statusCode, duration_ms: Math.round(performance.now() - started) });
		});
	}
	// A browser opens the MCP settings page at /mcp. A client's stream request still learns that only POST works.
	if (upload || (path === "/mcp" && (post || req.headers.authorization || req.headers.accept?.includes("text/event-stream")))) {
		if (upload ? req.method !== "PUT" || req.headers.origin !== undefined : !post)
			return error(res, 405, upload ? "PUT the file without a browser" : "Use POST");
		if (Number(req.headers["content-length"]) > (upload ? MAX_UPLOAD : 1024 * 1024))
			return error(res, 413, upload ? "Send a file up to 64 MB" : "Request too large");
		const key = /^Bearer ([\w-]{16,256})$/.exec(req.headers.authorization ?? "")?.[1];
		const v = key && (await api.verifyApiKey({ body: { key } }));
		if (!v || !v.valid || !v.key || !v.key.permissions?.studio?.includes("model") || v.key.referenceId !== firstUser())
			return error(res, 401, "Invalid or expired agent key");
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
	if (!post && path === "/portal.js") return serveWeb(path, req, res);
	// A phone asks for what adds the studio to its home screen, and for the page it shows when the computer can't be reached, without its sign-in.
	if (
		!post &&
		(path.startsWith("/assets/") || path.startsWith("/engines/") || ["/icon.svg", "/icon-180.png", "/manifest.json", "/sw.js", "/offline.html"].includes(path))
	)
		return serveWeb(path, req, res);

	const headers = new Headers({ cookie: req.headers.cookie ?? "", origin });
	const { response: found, headers: renewed } = await api.getSession({ headers, returnHeaders: true });
	// The studio has one owner. Other accounts, from when studios had passwords, keep their data but no longer sign in.
	const session = found?.user.id === firstUser() ? found : null;
	for (const cookie of renewed.getSetCookie()) res.appendHeader("set-cookie", cookie);
	const user = session?.user;
	const workspace = user && workspaceFor(user.id);
	if (!post && path === "/access")
		return json(res, {
			workspace,
			// The Mac app's studio makes sign-in links in the app, not with a command.
			mac: desktop,
			// The Mac app's own window signs itself in, so signing it out does nothing.
			app: desktop && /Electron\//.test(req.headers["user-agent"] ?? ""),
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
		if (path === "/access/use-code") {
			const account = redeem(String(data.code ?? ""));
			if (!account) return error(res, 403, "This link was already used, or it expired. Make a new one and open it here.");
			const { headers: set } = await api.openSession({
				body: { owner: account },
				headers: new Headers({ "user-agent": req.headers["user-agent"] ?? "" }),
				returnHeaders: true,
			});
			res.setHeader("set-cookie", set.getSetCookie());
			return json(res, {});
		}
		if (!session || !user) return error(res, 401, "Sign in first.");
		switch (path) {
			case "/access/logout": {
				dropCodes(user.id);
				await endDevice(session.session.id, origin, user.id);
				const result = await api.signOut({ headers, returnHeaders: true });
				res.setHeader("set-cookie", result.headers.getSetCookie());
				break;
			}
			case "/access/revoke": {
				const match = (await api.listSessions({ headers })).find((s) => s.id === data.id);
				if (!match) return error(res, 404, "Session not found");
				await api.revokeSession({ headers, body: { token: match.token } });
				dropCodes(user.id);
				await endDevice(match.id, origin, user.id);
				break;
			}
			case "/access/phone": {
				if (!phone) return error(res, 403, "This studio has an address of its own.");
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
	if (post && path === "/api/diagnostics/recovery") {
		if (!mobile) return error(res, 404, "Not found");
		const duration = req.headers["x-brozzle-outage-ms"];
		if (
			typeof duration !== "string" ||
			!/^[1-9]\d{0,5}$/.test(duration) ||
			Number(duration) > 900_000 ||
			req.headers["transfer-encoding"] ||
			Number(req.headers["content-length"] ?? 0)
		)
			return error(res, 400, "Expected an outage duration.");
		const now = performance.now();
		if (now - lastRecovery >= 5000) {
			lastRecovery = now;
			diagnose({ event: "mobile.connectivity", stage: "stream_recovered", duration_ms: Number(duration) });
		}
		return res.writeHead(204).end();
	}
	if (post && path === "/api/dictation") return dictate(req, res);
	if (post && path === "/api/dictation/prepare") return prepareDictation(res);
	if (!post && path.startsWith("/api/dictation/model/")) return phoneModel(path.slice("/api/dictation/model/".length), res);
	if (!post && path === "/settings") {
		// The sidebar polls the device list without reading the MCP keys.
		const keys = url.searchParams.has("devices") ? undefined : await api.listApiKeys({ headers, query: { limit: 100 } });
		return json(res, {
			...(keys && { keys: keys.apiKeys.map(({ id, name, expiresAt, lastRequest, permissions }) => ({ id, name, expiresAt, lastRequest, permissions })) }),
			sessions: (await api.listSessions({ headers })).map(({ id, createdAt, userAgent }) => ({
				id,
				createdAt,
				userAgent,
				current: session.session.id === id,
			})),
			studio: await whereabouts(address),
		});
	}
	if (!post && path === "/phone") {
		const tailscale = phone ? await phone.refresh().catch(() => "signed-out") : undefined;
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
	return serveWeb(path, req, res, workspace, mobile);
}

const server = createServer(
	(req, res) =>
		void handle(req, res).catch(() => {
			if (res.headersSent) res.end();
			else error(res, 400, "Couldn’t complete that request. Check the details and try again.");
		}),
);
server.requestTimeout = 0;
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
			void owner(home.api)
				.then(loginCode)
				.catch((error) => (console.error(error), null))
				.then((code) => process.send!({ code }));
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
	await Promise.all([shutdown(), closeDiagnostics()]);
	process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM", "disconnect"] as const) process.once(signal, close);

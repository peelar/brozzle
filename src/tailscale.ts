// An address for the owner's other devices, made by Tailscale on this computer. Only devices in their own network reach it.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** The Mac app has a short PATH, so the usual places are tried by name. */
const command = () =>
	process.env.TAILSCALE ??
	["/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale", "/usr/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"].find(existsSync);

/** The ones a phone's browser and Tailscale both allow for HTTPS. Another app may already have one. */
const PORTS = [443, 8443, 10000];

/** What's in the way of an address, if anything. */
export type Tailscale = "missing" | "signed-out" | "no-https" | "ready";
type Serving = {
	TCP?: Record<string, object>;
	Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
	AllowFunnel?: Record<string, boolean>;
	Foreground?: Record<string, Serving>;
};

async function tailscale(args: string[], timeout = 5000): Promise<string> {
	const file = command();
	if (!file) throw new Error("Tailscale isn't installed");
	// Tailscale waits for an answer when it wants something else first, so it gets a limit.
	return (await run(file, args, { timeout, env: { PATH: process.env.PATH, HOME: process.env.HOME, TAILSCALE_BE_CLI: "1" } })).stdout;
}

/** The address of the studio at `target`, such as `http://127.0.0.1:8080`, for other devices. What was turned on stays on. */
export function phoneAddress(folder: string, target: string, changed: (origin: string | undefined) => void) {
	const file = join(folder, "phone.json");
	/** The port taken in Tailscale, the studio it led to then, and the address that gave. */
	let saved: { port: number; target: string; origin: string } | undefined;
	try {
		saved = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		// Never turned on.
	}
	const keep = (next: typeof saved) => {
		saved = next;
		if (next) writeFileSync(file, JSON.stringify(next), { mode: 0o600 });
		else rmSync(file, { force: true });
		changed(next?.origin);
	};

	async function look() {
		if (!command()) return { state: "missing" as const };
		const { BackendState, CertDomains } = JSON.parse(await tailscale(["status", "--json", "--peers=false"]));
		if (BackendState !== "Running") return { state: "signed-out" as const };
		const host: string | undefined = CertDomains?.[0];
		return host ? { state: "ready" as const, host } : { state: "no-https" as const };
	}
	const serving = async (): Promise<Serving> => JSON.parse((await tailscale(["serve", "status", "--json"])).trim() || "{}") ?? {};
	const leadsTo = (now: Serving, host: string, port: number) => now.Web?.[`${host}:${port}`]?.Handlers?.["/"]?.Proxy;
	/** Whether another app holds the port. Funnel would put the studio on the internet. */
	const taken = (now: Serving, host: string, port: number) =>
		[now, ...Object.values(now.Foreground ?? {})].some(({ TCP, AllowFunnel }) => TCP?.[port] || AllowFunnel?.[`${host}:${port}`]);
	const originOf = (host: string, port: number) => `https://${host}${port === 443 ? "" : `:${port}`}`;
	async function serve(host: string, port: number) {
		await tailscale(["serve", "--bg", `--https=${port}`, target], 15000);
		if (leadsTo(await serving(), host, port) !== target) throw new Error("Tailscale didn't take the address");
		keep({ port, target, origin: originOf(host, port) });
	}

	/**
	 * Follows what changed since: the computer's name, the studio's own port, or Tailscale forgetting the entry, as after a reset or
	 * signing in again. The address stays the same. Only when another app took the port is it given up, and that app left alone.
	 */
	async function refresh(): Promise<Tailscale> {
		const { state, host } = await look();
		if (!host || !saved) return state;
		const now = await serving();
		const proxy = leadsTo(now, host, saved.port);
		if (proxy === undefined ? taken(now, host, saved.port) : proxy !== target && proxy !== saved.target) keep(undefined);
		else if (proxy !== target || saved.target !== target || saved.origin !== originOf(host, saved.port)) await serve(host, saved.port);
		return state;
	}
	async function turnOn() {
		const { host } = await look();
		if (!host) throw new Error("Tailscale isn't ready");
		const now = await serving();
		const port = PORTS.find((port) => leadsTo(now, host, port) === target) ?? PORTS.find((port) => !taken(now, host, port));
		if (!port) throw new Refusal("Tailscale’s HTTPS ports are all used by other apps on this computer.");
		await serve(host, port);
	}
	async function turnOff() {
		if (!saved) return;
		const { state, host } = await look();
		if (!host && state !== "missing") throw new Refusal("Connect Tailscale on this computer first, so that it can drop the address.");
		if (host && leadsTo(await serving(), host, saved.port) === target) await tailscale(["serve", `--https=${saved.port}`, "off"], 15000);
		keep(undefined);
	}

	let last: Promise<unknown> = Promise.resolve();
	const inTurn = <T>(task: () => Promise<T>): Promise<T> => {
		const next = last.then(task, task);
		last = next.catch(() => {});
		return next;
	};
	// Tailscale may start after the studio, wake later than it or forget the entry, so it is asked again every so often while the
	// address is on. It remembers the address itself, so the saved one counts until it can be asked.
	if (saved) changed(saved.origin);
	const check = () => {
		if (saved) void inTurn(refresh).catch(() => {});
		setTimeout(check, 30000).unref();
	};
	check();
	/** Pages that ask at the same time share one answer, since Tailscale can be slow. */
	let asked: Promise<Tailscale> | undefined;
	return { refresh: () => (asked ??= inTurn(refresh).finally(() => (asked = undefined))), turnOn: () => inTurn(turnOn), turnOff: () => inTurn(turnOff) };
}

/** A reason the person can do something about. */
export class Refusal extends Error {}

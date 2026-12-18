// What stands between the studio and the printer.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Effect } from "effect";
import type { Connection } from "./api.ts";
import { discover, Discovery } from "./discovery.ts";
import { api, BambuddyError, type BambuddyUser, connectMcp, getAccess, type PrinterStatus } from "./bambuddy.ts";
import { approver, approverProblem } from "./print-job.ts";

const TIMEOUT = 8_000;
/** With one of these the agent could start a print, so its key is refused. */
const STARTS_PRINTS = ["queue:start_unreviewed", "queue:update_all"];
const AGENT_NEEDS = ["printers:read", "queue:read_all", "queue:create", "library:read_all", "library:upload", "settings:read"];
const APPROVER_NEEDS = ["printers:read", "printers:clear_plate", "queue:read_all", "queue:update_all"];

type Found = Pick<Connection, "step" | "problem">;
const result = (found: Found): Connection => ({ printers: [], slicer: null, ...found });
const missing = ({ permissions }: BambuddyUser, needs: string[]) => needs.filter((permission) => !permissions.includes(permission));

/** Why a call failed, without the address or anything Bambuddy said, since the page shows it. */
function reasonFor(error: unknown, step: "agent-key" | "approver-key" | "mcp"): Found {
	if (!(error instanceof BambuddyError)) return { step: "unreachable", problem: "Bambuddy doesn't answer." };
	if (error.status >= 500) return { step: "unreachable", problem: `Bambuddy answers with an error (${error.status}).` };
	const name = step === "approver-key" ? "approval key" : "agent key";
	return { step, problem: error.status === 401 ? `Bambuddy doesn't know the ${name}.` : `Bambuddy refuses the ${name} (${error.status}).` };
}

const probe = <A>(read: (signal: AbortSignal) => Promise<A>) =>
	Effect.tryPromise({
		try: (signal) => read(AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)])),
		catch: (error) => error,
	});

const discovery = discover.pipe(
	Effect.provideService(Discovery, {
		printers: probe(async (signal) => {
			const found = await api<{ id: number; name: string; model: string | null; is_active: boolean }[]>("/printers/", { signal });
			return found.filter((p) => p.is_active).map(({ id, name, model }) => ({ id, name, model }));
		}),
		status: (id) =>
			probe(async (signal) => {
				const status = await api<PrinterStatus>(`/printers/${id}/status`, { signal });
				if (!status?.connected) return { state: "offline" };
				if (!["RUNNING", "PAUSE", "PREPARE", "SLICING"].includes(status.state ?? "")) return { state: "ready" };
				return { state: "busy", job: { paused: status.state === "PAUSE", progress: status.progress, minutesLeft: status.remaining_time } };
			}),
		slicer: probe(async (signal) => {
			const { use_slicer_api: isOn } = await api<{ use_slicer_api: boolean }>("/settings/ui-flags", { signal });
			if (!isOn) return false;
			const presets = await api<Record<string, { printer?: unknown[] } | string>>("/slicer/presets", { signal });
			return Object.values(presets).some((tier) => typeof tier === "object" && (tier.printer?.length ?? 0) > 0);
		}),
	}),
);

/** Stops at the first thing that has to be fixed. With `ready` and `no-printer` comes a client for the agent's tools. */
export async function inspectConnection(): Promise<{ connection: Connection; client?: Client }> {
	const { key } = getAccess();
	const problem = approverProblem();
	if (!key && problem === "missing") return { connection: result({ step: "unconfigured" }) };
	if (!key) return { connection: result({ step: "agent-key", problem: "The agent key is missing." }) };
	if (problem === "missing") return { connection: result({ step: "approver-key", problem: "The approval key is missing." }) };
	if (problem === "same")
		return { connection: result({ step: "approver-key", problem: "Both keys are the same one, so the agent could start prints. Make a second key." }) };

	try {
		const agent = await api<BambuddyUser>("/auth/me", { signal: AbortSignal.timeout(TIMEOUT) });
		const starts = agent.is_admin || agent.permissions.some((permission) => STARTS_PRINTS.includes(permission));
		if (starts)
			return {
				connection: result({ step: "agent-key", problem: "The agent key belongs to someone who may start prints. Use the key of a user who may not." }),
			};
		const lacks = missing(agent, AGENT_NEEDS);
		if (lacks.length) return { connection: result({ step: "agent-key", problem: `The agent key may not do enough. Missing: ${lacks.join(", ")}.` }) };
	} catch (error) {
		return { connection: result(reasonFor(error, "agent-key")) };
	}
	try {
		const lacks = missing(await approver(AbortSignal.timeout(TIMEOUT)), APPROVER_NEEDS);
		if (lacks.length) return { connection: result({ step: "approver-key", problem: `The approval key may not do enough. Missing: ${lacks.join(", ")}.` }) };
	} catch (error) {
		return { connection: result(reasonFor(error, "approver-key")) };
	}

	let client: Client;
	try {
		client = await connectMcp(TIMEOUT);
	} catch (error) {
		const status = (error as { code?: unknown }).code;
		if (status === 404) return { connection: result({ step: "mcp", problem: "Bambuddy's MCP server is off." }) };
		if (status === 401 || status === 403) return { connection: result({ step: "mcp", problem: "Bambuddy's MCP server refuses the agent key." }) };
		return { connection: result({ step: "mcp", problem: "Bambuddy's MCP server doesn't answer." }) };
	}
	try {
		const { printers, slicer } = await Effect.runPromise(discovery);
		return { connection: { step: printers.length ? "ready" : "no-printer", printers, slicer }, client };
	} catch (error) {
		await client.close();
		return { connection: result(reasonFor(error, "agent-key")) };
	}
}

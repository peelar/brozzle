import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Connection } from "./api.ts";
import type { Tool } from "./mcp.ts";

export type PrinterTools =
	| { kind: "none"; tools: [] }
	| { kind: "lan"; tools: Tool[] }
	| { kind: "bambuddy"; tools: Tool[]; client: Client };

/** Only an unchanged, previously verified client can survive a temporary outage. */
export function afterInspection(current: PrinterTools["kind"], step: Connection["step"], client?: Client) {
	if (client && (step === "ready" || step === "no-printer")) {
		return { action: current === "bambuddy" ? "reuse" : "install", client } as const;
	}
	return { action: current === "bambuddy" && step === "unreachable" ? "retain" : "remove" } as const;
}

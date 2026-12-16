import type { Connection } from "../../src/api.ts";
import { isBroken } from "./connections.ts";

export function printerStatus(connection: Connection | null) {
	if (isBroken(connection)) return "attention";
	if (connection?.step !== "ready" || !connection.printers.length) return undefined;
	return connection.printers.some(p => p.state === "offline" || p.problem) ? "attention" : "connected";
}

export const statusLabel = { connected: "Printer connected", attention: "Printer needs attention" };

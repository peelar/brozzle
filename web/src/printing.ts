import type { Connection, Printer } from "../../src/api.ts";
import { printerCapabilities } from "../../src/capabilities.ts";

/** A printer that turns the menu's dot to attention. The Printing page marks the same ones. */
export const needsAttention = ({ state, problem }: Printer) => state === "offline" || !!problem;

export function printerStatus(connection: Connection | null) {
	if (printerCapabilities(connection?.step).needsAttention) return "attention";
	if (connection?.step !== "ready" || !connection.printers.length) return undefined;
	if (connection.printers.some(needsAttention)) return "attention";
	return connection.printers.some(({ state, job }) => state === "busy" && !job?.paused) ? "printing" : "connected";
}

export const statusLabel = { connected: "Printer connected", printing: "Print in progress", attention: "Printer needs attention" };

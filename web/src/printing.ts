import type { Connection, Printer } from "../../src/api.ts";
import { printerCapabilities } from "../../src/capabilities.ts";

/** A printer that turns the menu's dot to attention. The Printing page marks the same ones. */
export const needsAttention = ({ state, problem }: Printer) => state === "offline" || !!problem;

export function printerStatus(connection: Connection | null) {
	if (printerCapabilities(connection?.step).needsAttention) return "attention";
	if (connection?.step !== "ready" || !connection.printers.length) return undefined;
	return connection.printers.some(needsAttention) ? "attention" : "connected";
}

export const statusLabel = { connected: "Printer connected", attention: "Printer needs attention" };

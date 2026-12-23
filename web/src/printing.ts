import type { BoardItem, Connection, Design, Print, Printer } from "../../src/api.ts";
import { printerCapabilities } from "../../src/capabilities.ts";

export function printName(item: BoardItem, designs: readonly Design[]) {
	const design = item.design && designs.find((d) => d.id === item.design?.id);
	const version = design?.versions.find((v) => v.number === item.design?.version);
	return design && version && item.title === `${design.id}-v${version.number}.gcode.3mf` ? `${design.name} v${version.number}` : item.title;
}

/** Turned down on its card. The job itself stays in the queue, on hold. */
export const isDeclined = ({ status, note }: Print) => status === "done" && note === "Declined";

/** A printer that turns the menu's dot to attention. The Printing page marks the same ones. */
export const needsAttention = ({ state, problem }: Printer) => state === "offline" || !!problem;

export function printerStatus(connection: Connection | null) {
	if (printerCapabilities(connection?.step).needsAttention) return "attention";
	if (connection?.step !== "ready" || !connection.printers.length) return undefined;
	if (connection.printers.some(needsAttention)) return "attention";
	return connection.printers.some(({ state, job }) => state === "busy" && !job?.paused) ? "printing" : "connected";
}

export const statusLabel = { connected: "Printer connected", printing: "Print in progress", attention: "Printer needs attention" };

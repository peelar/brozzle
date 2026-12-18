import type { Connection } from "./api.ts";

/** Discovery only. A ready connection can list queue targets, not authorize a print. */
export type PrinterCapabilities = {
	setup: boolean;
	needsAttention: boolean;
	listTargets: boolean;
};

const checking = { setup: false, needsAttention: false, listTargets: false };
const setup = { ...checking, setup: true };
const blocked = { ...checking, needsAttention: true };
const steps = {
	checking,
	unconfigured: setup,
	"no-printer": setup,
	unreachable: blocked,
	"agent-key": blocked,
	"approver-key": blocked,
	mcp: blocked,
	ready: { ...checking, listTargets: true },
} satisfies Record<Connection["step"], PrinterCapabilities>;

export const printerCapabilities = (step?: Connection["step"]): Readonly<PrinterCapabilities> => steps[step ?? "checking"];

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
	unreachable: blocked,
	ready: { ...checking, listTargets: true },
} satisfies Record<Connection["step"], PrinterCapabilities>;

export const printerCapabilities = (step?: Connection["step"]): Readonly<PrinterCapabilities> => steps[step ?? "checking"];

/** Stored print notes shared by the queue and approval cards. */
export const ENABLE_CONTROL = "Turn on LAN Only Mode, then Developer Mode";
export const START_UNCONFIRMED = "Not clear whether it started";

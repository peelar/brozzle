import assert from "node:assert/strict";
import { it } from "node:test";
import { printerCapabilities } from "../src/capabilities.ts";

it("only a ready connection can list queue targets", () => {
	for (const step of [undefined, "checking", "unconfigured", "no-printer", "unreachable", "agent-key", "approver-key", "mcp"] as const)
		assert.equal(printerCapabilities(step).listTargets, false, step);
	assert.equal(printerCapabilities("ready").listTargets, true);
});

it("missing printers need setup, while failed checks need attention", () => {
	assert.deepEqual(printerCapabilities(), { setup: false, needsAttention: false, listTargets: false });
	for (const step of ["unconfigured", "no-printer"] as const)
		assert.deepEqual(printerCapabilities(step), { setup: true, needsAttention: false, listTargets: false });
	for (const step of ["unreachable", "agent-key", "approver-key", "mcp"] as const)
		assert.deepEqual(printerCapabilities(step), { setup: false, needsAttention: true, listTargets: false });
});

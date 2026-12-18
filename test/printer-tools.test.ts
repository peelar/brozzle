import assert from "node:assert/strict";
import { it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterInspection } from "../src/printer-tools.ts";

it("only an already verified Bambuddy client survives a temporary outage", () => {
	assert.equal(afterInspection("bambuddy", "unreachable").action, "retain");
	assert.equal(afterInspection("none", "unreachable").action, "remove");
	assert.equal(afterInspection("lan", "unreachable").action, "remove");
	for (const step of ["agent-key", "approver-key", "mcp", "unconfigured"] as const)
		assert.equal(afterInspection("bambuddy", step).action, "remove");
});

it("a verified client supplies tools even before the first printer is added", () => {
	const client = new Client({ name: "test", version: "1" });
	for (const step of ["ready", "no-printer"] as const) {
		assert.equal(afterInspection("none", step, client).action, "install");
		assert.equal(afterInspection("bambuddy", step, client).action, "reuse");
		assert.equal(afterInspection("none", step).action, "remove");
	}
});

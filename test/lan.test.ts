import assert from "node:assert/strict";
import { it } from "node:test";
import { readAnswer, readStatus } from "../src/lan.ts";

const reply = (fields: object) => readAnswer({ print: { command: "project_file", sequence_id: "17", ...fields } }, "project_file", "17");

it("reads an error code without a result only for the command we sent", () => {
	const refused = { ok: false, reason: "Printer error 05024007", code: 84033543 };
	assert.deepEqual(reply({ err_code: 84033543 }), refused);
	assert.deepEqual(reply({ sequence_id: 17, err_code: "84033543" }), refused);
	assert.deepEqual(reply({ err_code: -1 }), { ok: false, reason: "Printer error FFFFFFFF", code: -1 });
	assert.equal(reply({ sequence_id: [17], err_code: 84033543 }), undefined);
	assert.equal(reply({ sequence_id: 18, err_code: 84033543 }), undefined);
	assert.equal(reply({ command: "ams_filament_setting", err_code: 84033543 }), undefined);
});

it("keeps ambiguous replies unconfirmed and preserves explicit results", () => {
	assert.equal(reply({}), undefined);
	assert.equal(reply({ err_code: 0 }), undefined);
	assert.equal(reply({ err_code: "invalid" }), undefined);
	assert.deepEqual(reply({ sequence_id: 17, result: "SUCCESS", err_code: 0 }), { ok: true });
	assert.deepEqual(reply({ result: "failed", reason: "mqtt message verify failed", err_code: 42 }), {
		ok: false,
		reason: "mqtt message verify failed",
		code: 42,
	});
});

it("recognizes the MQTT verification alert even when the printer omits its access flag", () => {
	const hms = [{ attr: 0x05000500, code: 0x00010007 }];
	assert.equal(readStatus({ hms }).isOpen, false);
	assert.equal(readStatus({ hms, fun: "0" }).isOpen, false);
	assert.equal(readStatus({ hms: [] }).isOpen, null);
	assert.equal(readStatus({ hms: [{ attr: 0x05000500, code: 0x00010008 }] }).isOpen, null);
	assert.equal(readStatus({ fun: "20000000" }).isOpen, false);
	assert.equal(readStatus({ fun: "0" }).isOpen, true);
});

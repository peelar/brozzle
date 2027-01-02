import assert from "node:assert/strict";
import { test } from "node:test";
import { plan } from "../scripts/release.mjs";

const base = { stable: "0.5.42", requested: "0.6.0", changed: true, promote: false };
test("only changed inputs produce a nightly and counters are numeric", () => {
	assert.equal(plan(base), "0.6.0-nightly.1");
	assert.equal(plan({ ...base, nightly: "0.6.0-nightly.9" }), "0.6.0-nightly.10");
	assert.equal(plan({ ...base, changed: false }), undefined);
});
test("stable only promotes an outstanding nightly, even if main has advanced", () => {
	assert.equal(plan({ ...base, promote: true }), undefined);
	assert.equal(plan({ ...base, promote: true, nightly: "0.5.43-nightly.1" }), "0.5.43");
	assert.equal(plan({ ...base, promote: true, nightly: "0.5.42-nightly.1" }), undefined);
});
test("after promotion the next change starts the next patch", () => {
	const promoted = { ...base, stable: "0.6.0", nightly: "0.6.0-nightly.4" };
	assert.equal(plan(promoted), "0.6.1-nightly.1");
	assert.equal(plan({ ...promoted, changed: false }), undefined);
	assert.equal(plan({ ...promoted, requested: "0.7.0" }), "0.7.0-nightly.1");
});

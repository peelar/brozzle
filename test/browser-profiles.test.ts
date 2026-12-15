import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { hasSlicer, machineOf, presetNames } from "../src/profiles.ts";
import { FILAMENT_NAMES, PROFILES, project } from "../src/project.ts";

test("browser setup offers only matching build volumes, materials and processes", { skip: !hasSlicer() }, () => {
	const block = readFileSync(new URL("../web/verify/fixtures/block.stl", import.meta.url));
	for (const [profile, { space, filaments }] of Object.entries(PROFILES)) {
		assert.deepEqual(space, machineOf(profile).space, profile);
		const processes = presetNames("process", profile);
		const materials = presetNames("filament", profile);
		for (const filament of FILAMENT_NAMES) {
			if (!filaments[filament]) continue;
			assert.ok(materials.includes(filaments[filament]), filaments[filament]);
			for (const mode of ["prototype", "standard", "production"] as const) {
				const bytes = project(block, { profile, mode, filament, supports: false });
				const config = JSON.parse(/\{"printer_model".*?\}(?=PK)/s.exec(Buffer.from(bytes).toString())![0]);
				assert.ok(processes.includes(config.print_settings_id), config.print_settings_id);
				assert.deepEqual(config.filament_settings_id, [filaments[filament]]);
			}
		}
	}
});

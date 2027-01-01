// Filament presets from a manufacturer's file, with the real slicer. Needs `npm run engines -- slicer`.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { hasSlicer } from "../src/profiles.ts";
import { slice } from "../src/slicer.ts";
import { unzip, zipEntries, zipFiles } from "../src/zip.ts";

const data = (process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "filaments-")));
after(() => rmSync(data, { recursive: true, force: true }));
const P1S = "Bambu Lab P1S 0.4 nozzle";
const H2S = "Bambu Lab H2S 0.4 nozzle";
const block = readFileSync(new URL("../web/verify/fixtures/block.stl", import.meta.url));
/** As eSUN and Polymaker publish them for Bambu Studio. */
const silk = {
	name: "Acme Silk @BBL X1",
	from: "User",
	inherits: "",
	filament_id: "ACME01",
	filament_type: ["PLA"],
	filament_vendor: ["Acme"],
	nozzle_temperature: ["231"],
	nozzle_temperature_initial_layer: ["233"],
	filament_max_volumetric_speed: ["7.5"],
	filament_flow_ratio: ["0.93"],
	filament_start_gcode: ["M104 S999 ; from the file"],
	bed_type: ["Cool Plate"],
	compatible_printers: [P1S, "Bambu Lab X1 Carbon 0.4 nozzle", "Another Printer"],
};
const fileOf = (preset: object) => new Blob([JSON.stringify(preset)]);

describe("filament presets from a file", { skip: !hasSlicer() && "the slicer isn't installed" }, () => {
	beforeEach(async () => {
		rmSync(join(data, "filaments.json"), { force: true });
		(await import("../src/filaments.ts")).readAdded();
	});
	const gcodeOf = async (printer: string, filament: string, colors?: Parameters<typeof slice>[2]["colors"]) => {
		const { file, facts } = await slice(block, "block", { printer, mode: "standard", filament, plate: "Textured PEI Plate", colors });
		const gcode = unzip(zipEntries(file).find(({ name }) => name === "Metadata/plate_1.gcode")!).toString();
		return { facts, gcode, of: (name: string) => new RegExp(`^; ${name} = (.*)$`, "m").exec(gcode)?.[1] };
	};

	it("keeps a default per printer profile and material until the profile is removed", async () => {
		const { addFilaments, filamentPresets, readAdded, removeFilament, setFilamentDefault } = await import("../src/filaments.ts");
		const selected = (printer: string) =>
			filamentPresets(printer)
				.filter((item) => item.default)
				.map(({ name }) => name);
		const choice = { profile: P1S, type: "PLA", name: silk.name };
		await addFilaments(fileOf(silk));
		setFilamentDefault(choice);
		readAdded();
		assert.deepEqual(selected(P1S), [silk.name]);
		assert.deepEqual(selected("Bambu Lab X1 Carbon 0.4 nozzle"), []);
		for (const invalid of [null, { ...choice, profile: H2S }, { ...choice, type: "PETG" }, { ...choice, name: "Unknown" }])
			assert.throws(() => setFilamentDefault(invalid), /Choose a filament profile/);
		removeFilament(silk.name);
		await addFilaments(fileOf(silk));
		assert.deepEqual(selected(P1S), []);
	});

	it("slices with what the file says, and never with its G-code", async () => {
		const { addFilaments, filamentPresets, listAdded, readAdded, removeFilament } = await import("../src/filaments.ts");
		assert.deepEqual(await addFilaments(fileOf(silk)), { added: [silk.name] });
		readAdded();
		assert.deepEqual(listAdded(), [{ name: silk.name, label: "Acme Silk", type: "PLA", vendor: "Acme", printers: [P1S, "Bambu Lab X1 Carbon 0.4 nozzle"] }]);
		assert.ok(filamentPresets(P1S).some(({ name }) => name === silk.name));
		assert.ok(!filamentPresets(H2S).some(({ name }) => name === silk.name));

		const { facts, gcode, of } = await gcodeOf(P1S, silk.name);
		assert.deepEqual([facts.filament, facts.filamentType, facts.filamentId], [silk.name, "PLA", "ACME01"]);
		assert.deepEqual(["nozzle_temperature", "nozzle_temperature_initial_layer", "filament_max_volumetric_speed", "filament_flow_ratio"].map(of), [
			"231",
			"233",
			"7.5",
			"0.93",
		]);
		assert.match(gcode, /^M10[49] S231/m);
		assert.doesNotMatch(gcode, /S999/);
		assert.match(of("filament_start_gcode")!, /filament start gcode/);

		removeFilament(silk.name);
		assert.deepEqual(listAdded(), []);
		await assert.rejects(gcodeOf(P1S, silk.name), /no filament preset/);
	});

	it("prints two colors with it on a printer whose presets have a value for each hotend", async () => {
		const { addFilaments } = await import("../src/filaments.ts");
		// Bambu Studio writes nil where a hotend keeps the value of the preset below.
		const file = { ...silk, inherits: "Generic PLA @BBL H2S", nozzle_temperature: ["231", "nil"], compatible_printers: [H2S] };
		await addFilaments(fileOf(file));
		const colors = {
			paint: [
				{
					triangles: block.readUInt32LE(80),
					bands: [
						{ color: "#ffffff", to: 3.12 },
						{ color: "#d8232a", from: 3.12 },
					],
				},
			],
			spools: ["#ffffff", "#d8232a"].map((design, tray) => ({ design, tray, name: "", color: design.toUpperCase() })),
		};
		const { facts, of } = await gcodeOf(H2S, silk.name, colors);
		assert.equal(facts.filaments?.length, 2);
		assert.deepEqual([of("nozzle_temperature"), of("filament_max_volumetric_speed")], ["231,231", "7.5,7.5"]);
	});

	it("takes the filaments of a ZIP, keeps the slicer's own, and replaces one that is added again", async () => {
		const { addFilaments, listAdded } = await import("../src/filaments.ts");
		const zip = zipFiles({
			"P1S/silk.json": JSON.stringify(silk),
			"P1S/own.json": JSON.stringify({ ...silk, name: "eSUN PLA+ @BBL X1C" }),
			"P1S/process.json": JSON.stringify({ name: "0.20mm Acme", type: "process", layer_height: "0.2" }),
			"bundle_structure.json": "{}",
			"readme.txt": "hello",
		});
		assert.deepEqual(await addFilaments(new Blob([new Uint8Array(zip)])), { added: [silk.name, "eSUN PLA+ (added) @BBL X1C"] });
		await addFilaments(new Blob([new Uint8Array(zip)]));
		assert.equal(listAdded().length, 2);
	});

	it("fills in a base from the same ZIP, and the printers of the slicer's own preset it changes", async () => {
		const { addFilaments, filamentPresets, listAdded } = await import("../src/filaments.ts");
		const { compatible_printers, ...base } = silk;
		const zip = zipFiles({
			"bundle_structure.json": JSON.stringify({ bundle_type: "filament config bundle", filament_name: "Acme Silk", version: "02.05.00.56" }),
			"Acme/base.json": JSON.stringify({ ...base, name: "Acme Silk @base" }),
			"Acme/p1s.json": JSON.stringify({ name: "Acme Silk @P1S", inherits: "Acme Silk @base", filament_flow_ratio: ["0.97"], compatible_printers }),
			"Acme/hot.json": JSON.stringify({ name: "Acme Hot", inherits: "Generic PLA", nozzle_temperature: ["241"] }),
		});
		assert.deepEqual(await addFilaments(new Blob([new Uint8Array(zip)])), { added: ["Acme Silk @P1S", "Acme Hot"] });
		assert.ok(listAdded().every(({ printers }) => printers.includes(P1S)));
		const { of } = await gcodeOf(P1S, "Acme Silk @P1S");
		assert.deepEqual([of("nozzle_temperature"), of("filament_flow_ratio"), of("filament_ids")], ["231", "0.97", "ACME01"]);
		assert.ok(filamentPresets(P1S).some(({ name, added }) => name === "Acme Hot" && added));
		const loop = { ...base, name: "A", inherits: "B" };
		const loops = zipFiles({
			"a.json": JSON.stringify({ ...loop, compatible_printers }),
			"b.json": JSON.stringify({ ...loop, name: "B", inherits: "A", compatible_printers }),
		});
		await assert.rejects(addFilaments(new Blob([new Uint8Array(loops)])), /inherits from itself/);
	});

	it("doesn't warn about another brand's spool that the printer can only call generic", async () => {
		const { addFilaments } = await import("../src/filaments.ts");
		const { isNamedGeneric } = await import("../src/lan-tools.ts");
		await addFilaments(fileOf(silk));
		assert.ok(isNamedGeneric("GFL99", silk.name, P1S));
		assert.ok(!isNamedGeneric("GFA00", silk.name, P1S));
		assert.ok(!isNamedGeneric("GFL99", "Bambu PLA Basic @BBL P1S 0.4 nozzle", P1S));
	});

	it("says what is wrong with a file and adds nothing of it", async () => {
		const { addFilaments, listAdded } = await import("../src/filaments.ts");
		const { nozzle_temperature: _, ...partial } = silk;
		for (const [file, problem] of [
			[{ ...silk, nozzle_temperature: ["2310"] }, /nozzle_temperature is 2310, outside 150 to 350/],
			[{ ...silk, filament_vendor: ["Acme\nM104 S300"] }, /filament_vendor can’t be read/],
			[{ ...silk, name: "Acme\nM104 S300" }, /no name/],
			[{ ...silk, compatible_printers: ["Another Printer"] }, /isn’t for a Bambu Lab printer/],
			[{ ...partial, inherits: "Acme Base" }, /only changes Acme Base/],
			[{ name: "0.20mm Acme", type: "process", layer_height: "0.2" }, /no filament profile in it/],
			["text", /no filament profile in it/],
		] as const)
			await assert.rejects(addFilaments(fileOf(file as object)), problem);
		await assert.rejects(addFilaments(new Blob(["solid block"])), /isn’t a filament profile/);
		await assert.rejects(
			addFilaments(new Blob([new Uint8Array(zipFiles({ "a.json": JSON.stringify(silk), "b.json": JSON.stringify({ ...silk, filament_type: ["?"] }) }))])),
			/no \? profile/,
		);
		assert.deepEqual(listAdded(), []);
	});

	it("leaves out a preset whose base an update of the slicer dropped", async () => {
		const { addFilaments, filamentPresets, listAdded, readAdded } = await import("../src/filaments.ts");
		await addFilaments(fileOf(silk));
		const path = join(data, "filaments.json");
		writeFileSync(path, readFileSync(path, "utf8").replace(/"inherits":"[^"]*"/, '"inherits":"Gone"'));
		readAdded();
		assert.equal(listAdded().length, 1);
		assert.ok(filamentPresets(P1S).length > 50 && !filamentPresets(P1S).some(({ name }) => name === silk.name));
	});
});

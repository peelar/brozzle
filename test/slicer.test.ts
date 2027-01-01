// The real slicer, in a process of its own. Needs `npm run engines -- slicer`.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { MODES, PRINTER } from "../src/presets.ts";
import { hasSlicer, presetNames } from "../src/profiles.ts";
import { layersOf, slice, type SliceJob } from "../src/slicer.ts";
import { unzip, zipEntries } from "../src/zip.ts";

const block = readFileSync(new URL("../web/verify/fixtures/block.stl", import.meta.url));
const job: SliceJob = { printer: PRINTER, mode: "standard", filament: "Generic PLA", plate: "Textured PEI Plate" };
/** The block, as many times as wide and deep, and moved to the right. */
function scaled(wider: number, deeper: number, right = 0): Buffer {
	const wide = Buffer.from(block);
	for (let at = 84 + 12; at < wide.length; at += 50)
		for (let n = at; n < at + 36; n += 12) {
			wide.writeFloatLE(wide.readFloatLE(n) * wider + right, n);
			wide.writeFloatLE(wide.readFloatLE(n + 4) * deeper, n + 4);
		}
	return wide;
}
const open = (file: Buffer) => Object.fromEntries(zipEntries(file).map((entry) => [entry.name, unzip(entry).toString()]));

describe("slicing without another server", { skip: !hasSlicer() && "the slicer isn't installed" }, () => {
	it("makes a file with everything a printer reads, and facts from its G-code", async () => {
		const stages = new Set<string>();
		const { file, facts, process } = await slice(block, 'block "v1" & co', { ...job, settings: { enable_support: "1" } }, (_, stage) => stages.add(stage));
		const parts = open(file);
		const gcode = parts["Metadata/plate_1.gcode"]!;
		assert.equal(parts["Metadata/plate_1.gcode.md5"], createHash("md5").update(gcode).digest("hex").toUpperCase());
		assert.match(gcode, /^; printer_model = Bambu Lab P1S$/m);
		assert.match(gcode, /^; enable_support = 1$/m);
		assert.match(parts["Metadata/slice_info.config"]!, /printer_model_id" value="C12"/);
		assert.match(parts["Metadata/slice_info.config"]!, /tray_info_idx="GFL99" type="PLA"/);
		assert.match(parts["Metadata/slice_info.config"]!, /block &#34;v1&#34; &#38; co/);
		assert.equal(JSON.parse(parts["Metadata/plate_1.json"]!).bed_type, "textured_plate");
		assert.equal(process, "0.20mm Standard @BBL X1C");
		assert.deepEqual(
			{ ...facts, minutes: 0, grams: 0 },
			{
				model: "Bambu Lab P1S",
				nozzle: "0.4",
				minutes: 0,
				grams: 0,
				filamentType: "PLA",
				filamentId: "GFL99",
				filament: "Generic PLA",
				layer: "0.2 mm",
				plate: "Textured PEI Plate",
			},
		);
		assert.ok(facts.minutes > 5 && facts.grams > 2, JSON.stringify(facts));
		assert.ok(stages.size > 2);
	});

	it("distinguishes enabling supports from generating them and skips inconclusive checks", async () => {
		const { facts } = await slice(block, "block", {
			...job,
			settings: { enable_support: "1" },
			verification: {
				engine: "SolidCraft",
				checks: [
					{ kind: "overhang", status: "warning", detail: "1 face beyond 45°" },
					{ kind: "holes", status: "unknown", detail: "Not checked" },
					{ kind: "dimensions", status: "warning", detail: "X 30 mm (target 40)" },
				],
			},
		});
		assert.equal(facts.warnings?.length, 2);
		assert.match(facts.warnings[0]!, /added no supports/);
		assert.match(facts.warnings[1]!, /target 40/);
	});

	it("finds the presets of every brand, also those Bambu Studio keeps in a folder of their own", () => {
		for (const brand of ["Bambu", "Generic", "eSUN", "Overture", "PolyTerra", "SUNLU"])
			assert.ok(
				presetNames("filament", PRINTER).some((name) => name.startsWith(brand)),
				brand,
			);
	});

	it("slices in every mode for every printer it can connect to", async () => {
		for (const model of ["X1 Carbon", "X1", "X1E", "P1P", "P1S", "P2S", "A1", "A1 mini", "A2L", "H2S"]) {
			const printer = `Bambu Lab ${model} 0.4 nozzle`;
			const filament = presetNames("filament", printer).find((name) => name.startsWith("Bambu PLA Basic") || name.startsWith("Generic PLA"))!;
			const layers = [];
			for (const mode of Object.keys(MODES) as SliceJob["mode"][]) {
				const { facts } = await slice(block, "block", { ...job, printer, mode, filament });
				assert.equal(facts.model, `Bambu Lab ${model}`);
				layers.push(parseFloat(facts.layer));
			}
			assert.ok(layers[0]! > layers[1]! && layers[1]! > layers[2]!, `${model}: ${layers.join(", ")}`);
		}
	});

	it("pauses before the layers asked for, with the printer profile's pause G-code, as Bambu Studio's Add pause does", async () => {
		// The block is 10 mm of 0.2 mm layers: layer 12 tops out at 2.4 mm, and 2.5 mm is first reached by layer 13 at 2.6 mm.
		const { file, facts } = await slice(block, "block", { ...job, pauses: [{ height_mm: 2.5 }, { layer: 12 }, { layer: 12 }] });
		const gcode = open(file)["Metadata/plate_1.gcode"]!;
		assert.deepEqual(
			facts.pauses?.map(({ layer, height }) => [layer, height]),
			[
				[12, 2.4],
				[13, 2.6],
			],
		);
		for (const layer of [12, 13])
			assert.match(gcode, new RegExp(`^M73 L${layer}\\nM991 S0 P${layer - 1} ;notify layer change\\n; PAUSE_PRINTING\\nM400 U1$`, "m"));
		assert.equal(gcode.match(/^M400 U1$/gm)?.length, 2);
		const [twelve, thirteen] = facts.pauses!;
		assert.ok(0 < twelve!.minutes && twelve!.minutes <= thirteen!.minutes && thirteen!.minutes < facts.minutes, JSON.stringify(facts));

		// A time goes to the first layer that starts at or after it.
		const late = (await slice(block, "block", { ...job, pauses: [{ after_minutes: thirteen!.minutes + 1 }] })).facts.pauses!;
		assert.ok(late[0]!.layer > 13 && late[0]!.minutes >= thirteen!.minutes + 1, JSON.stringify(late));

		await assert.rejects(slice(block, "block", { ...job, pauses: [{ layer: 1 }] }), /before the first layer/);
		await assert.rejects(slice(block, "block", { ...job, pauses: [{ height_mm: 11 }] }), /50 layers up to 10 mm/);
		await assert.rejects(slice(block, "block", { ...job, pauses: [{ layer: 5, height_mm: 1 }] }), /one of layer/);
	});

	it("prints stripes and separate parts from a spool each, next to a waste tower that has room", async () => {
		const [WHITE, RED] = ["#ffffff", "#d8232a"];
		const spools = [WHITE, RED, null].map((design, n) => ({ design, tray: 2 - n, name: "", color: ["#FFFFFF", "#D8232A", null][n]! }));
		// The block is 10 mm of 0.2 mm layers. 3.1 mm is the middle of layer 16, which belongs to one side or the other.
		const triangles = block.readUInt32LE(80);
		const paint = [
			{
				triangles,
				bands: [
					{ color: WHITE!, to: 3.12 },
					{ color: RED!, from: 3.12, to: 6 },
					{ color: WHITE!, from: 8 },
				],
			},
		];
		const mini = { ...job, printer: "Bambu Lab A1 mini 0.4 nozzle", filament: "Generic PLA @BBL A1M" };
		const { file, facts } = await slice(block, "block", { ...mini, colors: { paint, spools }, pauses: [{ layer: 31 }] });
		const parts = open(file);
		const changesOf = (gcode: string) => {
			const { changes, layers } = layersOf(gcode);
			return changes.map(({ layer, filament }) => [layer, filament, layers[layer - 1]!.height]);
		};
		assert.deepEqual(changesOf(parts["Metadata/plate_1.gcode"]!), [
			[17, 1, 3.4],
			[31, 2, 6.2],
			[41, 0, 8.2],
		]);
		assert.deepEqual(
			facts.filaments!.map(({ tray, design }) => [tray, design]),
			[
				[2, [WHITE]],
				[1, [RED]],
				[0, [null]],
			],
		);
		assert.deepEqual(
			facts.pauses?.map(({ layer }) => layer),
			[31],
		);
		assert.ok(facts.colorCost!.minutes > 0 && facts.colorCost!.grams > 0, JSON.stringify(facts));
		assert.match(parts["Metadata/slice_info.config"]!, /filament_maps" value="1 1 1"/);
		assert.equal(parts["Metadata/slice_info.config"]!.match(/<filament id=/g)?.length, 3);

		// All of them from one spool is the print there always was.
		const one = spools.map((spool) => ({ ...spool, tray: 0 }));
		const single = await slice(block, "block", { ...mini, colors: { paint, spools: one } });
		const plain = await slice(block, "block", mini);
		assert.deepEqual([single.facts.minutes, single.facts.grams, single.facts.colorCost], [plain.facts.minutes, plain.facts.grams, undefined]);

		// Two blocks next to each other: both filaments in every layer, and none on the wrong side.
		const two = Buffer.concat([block, scaled(1, 1, 60).subarray(84)]);
		two.writeUInt32LE(2 * triangles, 80);
		const beside = await slice(two, "two", {
			...mini,
			colors: {
				paint: [
					{ triangles, color: WHITE! },
					{ triangles, color: RED! },
				],
				spools,
			},
		});
		const gcode = open(beside.file)["Metadata/plate_1.gcode"]!;
		const { changes, layers } = layersOf(gcode);
		assert.equal(new Set(changes.map(({ layer }) => layer)).size, layers.length);
		const reach = [
			[Infinity, -Infinity],
			[Infinity, -Infinity],
		];
		let [filament, isPart] = [0, false];
		for (const line of gcode.slice(gcode.indexOf("; CHANGE_LAYER")).split("\n")) {
			if (/^T[01]$/.test(line)) [filament, isPart] = [Number(line.slice(1)), false];
			else if (line.startsWith("; FEATURE: ")) isPart = !/Prime tower|Custom/.test(line);
			else if (line.startsWith("; CHANGE_LAYER")) isPart = false;
			const x = isPart && /^G1 X([\d.]+) .*E\d*\.?\d+/.exec(line)?.[1];
			if (x) reach[filament] = [Math.min(reach[filament]![0]!, Number(x)), Math.max(reach[filament]![1]!, Number(x))];
		}
		assert.ok(reach[0]![1]! < reach[1]![0]!, JSON.stringify(reach));

		await assert.rejects(slice(scaled(5.5, 8), "wide", { ...mini, colors: { paint, spools } }), /no room on the plate for the waste tower/);
		await assert.rejects(slice(block, "block", { ...mini, colors: { paint, spools }, rotation: [90, 0, 0] }), /about Z only/);
		const thin = [
			{
				triangles,
				bands: [
					{ color: WHITE!, to: 5.02 },
					{ color: RED!, from: 5.02, to: 5.07 },
					{ color: WHITE!, from: 5.07 },
				],
			},
		];
		await assert.rejects(slice(block, "block", { ...mini, colors: { paint: thin, spools } }), /red is thinner than a layer/);
		await assert.rejects(slice(block, "block", { ...mini, colors: { paint: [{ triangles: 1, color: RED! }], spools } }), /don't belong to this model/);
	});

	it("refuses what doesn't fit, isn't known or would put G-code of its own into the print", async () => {
		await assert.rejects(slice(scaled(8, 12), "wide", job), /too close to exclusion area/);
		await assert.rejects(slice(block, "block", { ...job, filament: "Generic Wood" }), /no filament preset "Generic Wood".*Closest/);
		for (const name of ["layer_change_gcode", "post_process", "machine_start_gcode", "nonsense"]) {
			await assert.rejects(slice(block, "block", { ...job, settings: { [name]: "M104 S300" } }), /Unknown process settings/);
		}
		const stop = new AbortController();
		const stopped = slice(block, "block", job, () => stop.abort(), stop.signal);
		await assert.rejects(stopped, /abort/);
	});
});

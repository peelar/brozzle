import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { PurchasedPart, Reference } from "../../src/api.ts";
import { accessBox, checkAssembly, designOf, drawn } from "../../src/assembly.ts";
import { pack, stlCorners, type Presets } from "../../src/project.ts";

// A real 30 × 20 × 10 mm SolidCraft block, from the origin.
const block = await readFile(new URL("../verify/fixtures/block.stl", import.meta.url));
const box = (change: Partial<Reference> = {}): Reference => ({ x: 2, y: 3, z: 10, width: 7, depth: 8, height: 2, holes: [], ...change });
const part = (id: string, reference: Reference): PurchasedPart => ({
	id,
	reference,
	name: id,
	quantity: 1,
	owned: false,
	variant: "",
	source: "",
	url: "",
});
const checks = (change: Partial<Reference>, mesh: Uint8Array = block) => checkAssembly(mesh, [part("board", box(change))]);

test("an enclosure wall can touch, cut through, surround or be surrounded by the reference", () => {
	assert.equal(checks({})[0].status, "pass");
	assert.equal(checks({ x: -7, z: 2 })[0].status, "pass");
	assert.equal(checks({ z: 9.99 })[0].status, "warning");
	assert.equal(checks({ x: 6, y: 4, z: 4, width: 0.1, height: 0.1, depth: 0.1 })[0].status, "warning");
	assert.equal(checks({ x: -2, y: -2, z: -2, width: 35, depth: 25, height: 15 })[0].status, "warning");
	assert.equal(checks({ z: 3, x: -1, width: 0.99 })[0].status, "pass");
	assert.equal(checks({ z: 3, x: -1, width: 1.01 })[0].status, "warning");
});

test("insertion uses the model axes and flags a wall encountered only along the path", () => {
	const expected = {
		left: { x: -5, width: 7 },
		right: { x: 9, width: 7 },
		front: { y: -4, depth: 7 },
		back: { y: 11, depth: 7 },
		top: { z: 12, height: 7 },
		bottom: { z: 3, height: 7 },
	};
	for (const face of Object.keys(expected) as (keyof typeof expected)[]) {
		assert.deepEqual(accessBox(box({ access: { face, distance: 7 } })), box(expected[face]));
	}
	const plug = { y: 22, z: 5 };
	assert.deepEqual(
		checks({ ...plug, access: { face: "front", distance: 2 } }).map((c) => c.status),
		["pass", "pass"],
	);
	assert.deepEqual(
		checks({ ...plug, access: { face: "front", distance: 3 } }).map((c) => c.status),
		["pass", "warning"],
	);
});

test("a wall in front of a port is found on the port's own side and only at its height", () => {
	const port = { name: "USB-C", face: "left" as const, across: 3, up: 1, width: 4, height: 1, out: 1 };
	// Beside the block's right wall, at x 30. The port looks into it from 5 mm away, then from 12 mm, where the plug has room.
	const ofPort = (change: Partial<Reference>, ports = [port]) => checks({ y: 5, z: 4, ports, ...change }).map((c) => c.status);
	assert.deepEqual(ofPort({ x: 35 }), ["pass", "warning"]);
	assert.deepEqual(ofPort({ x: 42 }), ["pass", "pass"]);
	assert.deepEqual(ofPort({ x: 35 }, [{ ...port, face: "right" as never }]), ["pass", "pass"]);
	// Its middle 7 mm up leaves the top of the block, at 10, below the opening.
	assert.deepEqual(ofPort({ x: 35, height: 9 }, [{ ...port, up: 7 }]), ["pass", "pass"]);
	assert.deepEqual(ofPort({ x: 35, unplaced: true }), []);
});

test("a second component can block insertion without intersecting the print or the seated component", () => {
	const plug = part("plug", box({ access: { face: "front", distance: 4 } }));
	const cable = part("cable", box({ y: 1, depth: 2 }));
	const results = checkAssembly(block, [plug, cable]);
	assert.deepEqual(
		results.map((r) => r.status),
		["pass", "warning", "pass"],
	);
	assert.match(results[1].detail, /cable/);
	cable.reference!.depth = 3;
	assert.equal(checkAssembly(block, [plug, cable])[0].status, "warning");
});

// Scale and translate the same closed mesh to build a fixture with a square opening.
function solid(...boxes: Reference[]) {
	const mesh = Buffer.alloc(84 + boxes.length * (block.length - 84));
	mesh.writeUInt32LE((mesh.length - 84) / 50, 80);
	let at = 84;
	for (const ref of boxes) {
		const vertices = stlCorners(block);
		for (let i = 0; i < vertices.length; i += 9) {
			for (let j = 0; j < 9; j += 3) {
				mesh.writeFloatLE(ref.x + (vertices[i + j] * ref.width) / 30, at + 12 + j * 4);
				mesh.writeFloatLE(ref.y + (vertices[i + j + 1] * ref.depth) / 20, at + 16 + j * 4);
				mesh.writeFloatLE(ref.z + (vertices[i + j + 2] * ref.height) / 10, at + 20 + j * 4);
			}
			at += 50;
		}
	}
	return mesh;
}

test("a turned part takes up the room, and needs it, on the sides its own faces point to", () => {
	// 12 × 6 × 2 mm. The socket on its right side sits 1 mm from its front and flush with its underside.
	const port = { name: "USB-C", face: "right" as const, across: 1, up: 0.5, width: 2, height: 1, out: 0 };
	const flat = box({ width: 12, depth: 6, height: 2, ports: [port] });
	const at = (change: Pick<Reference, "up" | "spin">) => {
		const { solids, ports } = drawn(flat, { x: 100, y: 200, z: 300, ...change });
		const placed = ({ x, y, z }: Reference) => [x - 100, y - 200, z - 300];
		return [placed(solids[0]!), placed(ports[0]!.shape)];
	};
	const corner = [0, 0, 0];
	assert.deepEqual(at({}), [corner, [12, 0, 0]]);
	// Its right side now looks back, and its front to the right.
	assert.deepEqual(at({ spin: 90 }), [corner, [4, 12, 0]]);
	assert.deepEqual(at({ spin: 180 }), [corner, [-10, 4, 0]]);
	assert.deepEqual(at({ spin: 270 }), [corner, [0, -10, 0]]);
	assert.deepEqual(at({ up: "bottom" }), [corner, [12, 4, 1]]);
	// The socket is by its front, so it is at the top when that points up, and at the bottom when its back does.
	assert.deepEqual(at({ up: "front" }), [corner, [12, 0, 4]]);
	assert.deepEqual(at({ up: "back" }), [corner, [12, 1, 0]]);
	assert.deepEqual(at({ up: "right" }), [corner, [1, 0, 12]]);
	assert.deepEqual(at({ up: "left" }), [corner, [0, 0, -10]]);
	assert.deepEqual(at({ up: "front", spin: 90 }), [corner, [1, 12, 4]]);
});

test("a board standing on its edge is checked standing, with its mounting holes to the side", () => {
	// Between two walls 3 mm apart. A board 2 mm thick only goes in on its edge.
	const slot = solid(box({ x: 0, y: 0, z: 0, width: 20, depth: 2, height: 10 }), box({ x: 0, y: 5, z: 0, width: 20, depth: 2, height: 10 }));
	const board = { x: 2, y: 2.5, z: 0, width: 12, depth: 8, height: 2 };
	assert.equal(checks(board, slot)[0].status, "warning");
	assert.equal(checks({ ...board, up: "back" }, slot)[0].status, "pass");
	assert.equal(checks({ ...board, up: "back", spin: 90 }, slot)[0].status, "warning");
	// Lying flat its hole would go down. Now it goes to the front, or to the back, and the walls there have no opening.
	assert.equal(checks({ ...board, up: "front", y: 12, holes: [{ x: 4, y: 4, diameter: 2 }] }, slot)[1].status, "warning");
	assert.equal(checks({ ...board, up: "back", y: -5, holes: [{ x: 4, y: 4, diameter: 2 }] }, slot)[1].status, "warning");
	assert.equal(checks({ ...board, up: "front", y: -5, holes: [{ x: 4, y: 4, diameter: 2 }] }, slot)[1].status, "unknown");
});

// A 30 × 20 mm plate from z 10 to 13, with a 14 mm square opening from x 8 to 22 and y 3 to 17.
const plate = solid(
	box({ x: 0, y: 0, z: 10, width: 8, depth: 20, height: 3 }),
	box({ x: 22, y: 0, z: 10, width: 8, depth: 20, height: 3 }),
	box({ x: 8, y: 0, z: 10, width: 14, depth: 3, height: 3 }),
	box({ x: 8, y: 17, z: 10, width: 14, depth: 3, height: 3 }),
);
const whole = { x: 7.2, y: 2.2, z: 4.7, width: 15.6, depth: 15.6, height: 15 };
const key = { ...whole, below: { width: 13.95, depth: 13.95, height: 8.3 } };

test("a switch may sit with its rim on the plate, and not beside its hole or sunk into it", () => {
	assert.equal(checks(whole, plate)[0].status, "warning");
	assert.equal(checks(key, plate)[0].status, "pass");
	assert.equal(checks({ ...key, x: 7.3 }, plate)[0].status, "warning");
	assert.equal(checks({ ...key, z: 4.6 }, plate)[0].status, "warning");
	assert.equal(checks({ ...key, below: { ...key.below, width: 14.1 } }, plate)[0].status, "warning");
});

test("each of several alike is checked at its own place, and those without one are named", () => {
	const keys = (quantity: number, ...also: Reference["also"] & object) =>
		checkAssembly(plate, [{ ...part("key", box({ ...key, also })), quantity }]).map(({ status, detail }) => [status, detail]);
	const free = { x: 50, y: 0, z: 0 };
	assert.deepEqual(keys(2, free), [["pass", "All 2: Enough room."]]);
	assert.deepEqual(keys(3, { x: 0, y: -14, z: 0 }, free), [
		["pass", "No. 1 and 3: Enough room."],
		["warning", "No. 2: Runs into the print."],
	]);
	assert.deepEqual(keys(4, free, { ...free, x: 60 }), [
		["pass", "No. 1: Enough room."],
		["warning", "No. 2: Runs into key 3."],
		["warning", "No. 3: Runs into key 2."],
		["unknown", "3 of 4 placed. The others aren’t checked."],
	]);
});

test("a part's design is the one it names, or the project's only one, and otherwise not known", () => {
	const inProject = (reference: Partial<Reference>, ...designs: string[]) =>
		designOf({ designs: designs.map((design, version) => ({ design, version, requirement: "" })) }, box(reference));
	assert.equal(inProject({ design: "lid" }, "pad", "lid"), "lid");
	assert.equal(inProject({}, "pad", "lid"), undefined);
	assert.equal(inProject({}, "pad"), "pad");
	// Kept at two versions, it is still one design.
	assert.equal(inProject({}, "pad", "pad"), "pad");
	// Its design left the project: the one that stays isn't where it was placed.
	assert.equal(inProject({ design: "lid" }, "pad"), undefined);
	assert.equal(inProject({}), undefined);
});

test("vertical bores distinguish clear, obstructed off-centre and unconfirmed paths", () => {
	const floor = { x: 0, y: 0, z: 0, width: 10, depth: 10 };
	const plate = solid(
		box({ ...floor, width: 4 }),
		box({ ...floor, x: 6, width: 4 }),
		box({ ...floor, x: 4, width: 2, depth: 4 }),
		box({ ...floor, x: 4, y: 6, width: 2, depth: 4 }),
	);
	const board = { ...floor, z: 2, holes: [{ x: 5, y: 5, diameter: 2 }] };
	assert.deepEqual(
		checks(board, plate).map((c) => c.status),
		["pass", "pass"],
	);
	assert.equal(checks({ ...board, x: 0.1 }, plate)[1].status, "warning");
	assert.equal(checks({ ...board, x: 20 }, plate)[1].status, "unknown");
	assert.equal(checks({ ...board, z: 10 })[1].status, "warning");
	assert.equal(checks({ x: 4, y: 4, z: 0, width: 2, depth: 2 }, plate)[0].status, "pass");
});

test("a stud fits inside a board bore but intersects the board when displaced", () => {
	const board = { holes: [{ x: 3, y: 3, diameter: 3 }] };
	const stud = box({ width: 1, depth: 1, height: 4, x: 4.5, y: 5.5, z: 9 });
	assert.equal(checks(board, solid(stud))[0].status, "pass");
	assert.equal(checks({ ...board, y: 2 }, solid(stud))[0].status, "warning");
});

test("damaged mesh data never gives a clean bill of health", () => {
	assert.equal(checks({}, block.subarray(0, 100))[0].status, "unknown");
	const broken = Buffer.from(block);
	broken.writeFloatLE(NaN, 96);
	assert.equal(checks({}, broken)[0].status, "unknown");
});

test("assembly inspection leaves the original triangles and the slicer project byte-for-byte unchanged", () => {
	const input = Buffer.from(block);
	const presets: Presets = {
		printer: "P1S",
		model: "P1S",
		nozzle: "0.4",
		process: "Standard",
		plate: "PEI",
		filaments: [{ preset: "PLA", type: "PLA" }],
		space: [256, 256, 256],
		settings: {},
	};
	const before = pack(input, presets);
	checks({ access: { face: "left", distance: 50 }, holes: [{ x: 3, y: 3, diameter: 1 }] }, input);
	assert.deepEqual(input, block);
	assert.deepEqual(pack(input, presets), before);
});

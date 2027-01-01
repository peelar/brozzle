// What both agents are asked for, and what their part has to do. A brief gives every size the grader measures,
// and says how the part lies, so that nothing depends on a guess. The checks are the grader's own: never tell an agent more than the brief.
import { block, collider, createSolid, isClosed, piecesOf, type Point, ring, shift, type Solid, surface, turnX, unprintable } from "./solid.ts";

export type Check = { name: string; passed: boolean; detail?: string };
export type Task = { id: string; brief: string; pieces: number; check: (part: Solid, pieces: Solid[]) => Check[] };

const mm = (value: number) => `${Number(value.toFixed(2))} mm`;
const middle = ({ min, max }: Solid, axis: 0 | 1 | 2) => (min[axis] + max[axis]) / 2;
const range = (from: number, to: number, step: number) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, n) => from + n * step);
const near = (value: number, wanted: number, tolerance: number) => Math.abs(value - wanted) <= tolerance;
function sized({ size }: Solid, wanted: Point, tolerance = 0.15): Check {
	return { name: "outside size", passed: wanted.every((length, k) => near(size[k]!, length, tolerance)), detail: size.map(mm).join(" × ") };
}
/** Share of the points that are in the part. */
const share = (part: Solid, points: Point[]) => points.filter(part.has).length / points.length;
/** A round hole is clear just inside its radius and has material just outside. */
function bored(part: Solid, at: [number, number], diameter: number, from: number, to: number, tolerance = 0.3): boolean {
	return share(part, ring("z", at, (diameter - tolerance) / 2, from, to)) === 0 && share(part, ring("z", at, (diameter + tolerance) / 2, from, to)) === 1;
}

const plate: Task = {
	id: "adapter-plate",
	pieces: 1,
	brief: `Design an adapter plate, 90 mm long, 60 mm wide and 6 mm thick, with its vertical corners rounded to a 6 mm radius.
- Four screw holes of 4.5 mm diameter go all the way through. Their centers are 10 mm from the two nearest edges. Each has a 90° countersink on the top side that is 9 mm wide at the surface.
- In the center, a round pocket of 32 mm diameter goes 3 mm deep from the top, and a round hole of 22 mm diameter goes through the rest.
It lies flat with the top side up, its length along X and its width along Y.`,
	check(part) {
		const [x, y, low, top] = [middle(part, 0), middle(part, 1), part.min[2], part.max[2]];
		const screws = [-35, 35].flatMap((dx) => [-20, 20].map((dy): [number, number] => [x + dx, y + dy]));
		const corner = (reach: number) => [-1, 1].flatMap((i) => [-1, 1].map((j): Point => [x + i * (39 + reach), y + j * (24 + reach), low + 3]));
		return [
			sized(part, [90, 60, 6]),
			{ name: "screw holes", passed: screws.every((at) => bored(part, at, 4.5, low + 0.3, low + 3)) },
			{ name: "countersinks", passed: screws.every((at) => bored(part, at, 8, top - 0.5, top - 0.5) && bored(part, at, 6, top - 1.5, top - 1.5)) },
			{ name: "pocket", passed: bored(part, [x, y], 32, top - 2.6, top - 0.4) },
			{ name: "center hole", passed: bored(part, [x, y], 22, low + 0.4, low + 2.6) },
			// The diagonal leaves a 6 mm radius at 4.24 mm from its center.
			{ name: "round corners", passed: share(part, corner(4.05)) === 1 && share(part, corner(4.45)) === 0 },
		];
	},
};

const BOARD: Point = [65, 45, 16];
const box: Task = {
	id: "board-box",
	pieces: 2,
	brief: `Design a box with a separate lid for a circuit board. With everything on it, the board is 65 × 45 × 16 mm (length × width × height). It drops in from above.
- The space inside is at least 0.5 mm and at most 2 mm longer and wider than the board, and at least as high with the lid on. There is nothing else in that space.
- Walls and floor are 2 mm thick.
- A USB plug reaches the board through an opening in the middle of the short wall at the +X end: 10 mm wide and 5 mm high, with its lower edge 3 mm above the floor inside.
- The lid covers the whole box and has a lip that drops at least 2 mm into it. It stays in place without clips and lifts off by hand, so leave 0.1 to 0.4 mm of play on each side of the lip.
The box stands open side up with its length along X. Its lid lies next to it, turned so that both print without supports.`,
	check(part, pieces) {
		// The board goes into the box, and only into the box.
		const board = block(BOARD);
		const inside = (piece: Solid, size: Point[], bottom: number) =>
			range(-2, 2, 0.25).some((dx) =>
				range(-2, 2, 0.25).some(
					(dy) => !size.some(([x, y, z]) => piece.has([x + middle(piece, 0) + dx, y + middle(piece, 1) + dy, z + bottom + BOARD[2] / 2])),
				),
			);
		const [body, lid] = pieces.toSorted((a, b) => b.size[2] - a.size[2]);
		if (!body || !lid)
			return ["board fits", "walls", "USB opening", "lid goes on", "lid covers the box", "play of the lid"].map((name) => ({ name, passed: false }));
		const center: Point = [middle(body, 0), middle(body, 1), 0];
		const floor = range(0, 6, 0.05).find((z) => !body.has([center[0], center[1], body.min[2] + 0.02 + z])) ?? 0;
		const bottom = body.min[2] + floor + 0.05;
		const fits = inside(body, board, bottom);
		// Measured below the opening, which this would stick out of.
		const roomy = (
			[
				[BOARD[0] + 2.4, 2, 2],
				[2, BOARD[1] + 2.4, 2],
			] as Point[]
		).some((size) => inside(body, block(size), bottom + 1 - BOARD[2] / 2));
		const wallAt = (direction: Point) => {
			const along = range(0, 60, 0.05).map((t) => body.has([center[0] + direction[0] * t, center[1] + direction[1] * t, bottom + 1.5]));
			const start = along.indexOf(true);
			return start < 0 ? 0 : (along.indexOf(false, start) - start) * 0.05;
		};
		const walls = [wallAt([1, 0, 0]), wallAt([-1, 0, 0]), wallAt([0, 1, 0]), wallAt([0, -1, 0]), floor];
		const opening = (width: number, height: number) =>
			range(0, 1, 0.5).flatMap((t) =>
				range(-1, 1, 0.1).flatMap((s): Point[] =>
					[
						[(s * width) / 2, -height / 2],
						[(s * width) / 2, height / 2],
						[-width / 2, (s * height) / 2],
						[width / 2, (s * height) / 2],
					].map(([y, z]) => [body.max[0] - 0.5 - t, center[1] + y!, bottom + 5.5 + z!]),
				),
			);

		// Put the lid on, either way up, and lower it until it rests.
		const over = shift(center[0] - middle(lid, 0), center[1] - middle(lid, 1), body.max[2] - lid.min[2]);
		const flipped = turnX(180, middle(lid, 1), middle(lid, 2));
		const rests = [over, { to: (p: Point) => over.to(flipped.to(p)), back: (p: Point) => flipped.back(over.back(p)) }].map((pose) => {
			const hits = collider(lid, body);
			const at = (x: number, y: number, z: number) => hits({ to: (p) => shift(x, y, z).to(pose.to(p)), back: (p) => pose.back(shift(x, y, z).back(p)) });
			let drop = 0;
			while (drop < 20 && !at(0, 0, -drop - 0.1)) drop += 0.1;
			const play = ([dx, dy]: [number, number]) => range(0.05, 1.5, 0.05).find((t) => at(dx * t, dy * t, -drop + 0.05)) ?? Infinity;
			return { pose, drop, play };
		});
		const on = rests.toSorted((a, b) => b.drop - a.drop)[0]!;
		// The lid may close part of the opening, with a gap beside it.
		const around = opening(10.7, 5.7).filter((p) => body.has(p) || lid.has(on.pose.back([p[0], p[1], p[2] + on.drop])));
		const plugs = !opening(9.5, 4.5).some((p) => body.has(p) || lid.has(on.pose.back([p[0], p[1], p[2] + on.drop])));
		const plays = (
			[
				[1, 0],
				[0, 1],
			] as [number, number][]
		).map(([x, y]) => (on.play([x, y]) + on.play([-x, -y])) / 2);
		const covers = range(-1, 1, 0.1).every((i) =>
			range(-1, 1, 0.1).every((j) => {
				const [x, y] = [center[0] + (i * (body.size[0] - 1.5)) / 2, center[1] + (j * (body.size[1] - 1.5)) / 2];
				return range(0, 6, 0.4).some((z) => lid.has(on.pose.back([x, y, body.max[2] + 0.2 + z + on.drop])));
			}),
		);
		const height = body.max[2] - bottom;
		const lip = on.drop;
		// Nothing of the lid may reach down to the board.
		const clear = !surface(lid, 0.03).some((p) => {
			const [x, y, z] = on.pose.to(p);
			return Math.abs(x - center[0]) < BOARD[0] / 2 && Math.abs(y - center[1]) < BOARD[1] / 2 && z - on.drop < bottom + BOARD[2] - 0.1;
		});
		return [
			{ name: "board fits", passed: fits && !roomy && clear && height >= BOARD[2] - 0.1, detail: roomy ? "the space is too large" : undefined },
			{ name: "walls", passed: walls.every((wall) => near(wall, 2, 0.15)), detail: walls.map(mm).join(", ") },
			{ name: "USB opening", passed: plugs && around.length >= 0.9 * opening(10.7, 5.7).length },
			{ name: "lid goes on", passed: lip >= 1.9, detail: `drops ${mm(lip)} into the box` },
			{ name: "lid covers the box", passed: covers },
			{
				name: "play of the lid",
				passed: plays.every((play) => play >= 0.1 && play <= 0.45),
				detail: plays.map((play) => (play === Infinity ? "loose" : mm(play))).join(", "),
			},
		].map(({ detail, ...check }) => ({ ...check, ...(detail && { detail }) }));
	},
};

const PIPE = 20;
const clip: Task = {
	id: "pipe-clip",
	pieces: 1,
	brief: `Design a clip that holds a pipe of 20 mm outside diameter on a wall. The pipe snaps in from the front by hand and stays in by itself.
- The clip is 15 mm long along the pipe and holds the pipe around more than half of its circumference. The mouth at the front is 15 to 18 mm wide. The pipe may have at most 0.5 mm of room all around.
- The back is flat against the wall. One countersunk 4 mm screw goes through it, straight behind the middle of the pipe: a 4.5 mm hole with a countersink 8 mm wide. Its head must not touch the pipe, and a 7 mm screwdriver has to reach it through the mouth.
It prints without supports, standing with the pipe's axis along Z. The wall is on the −Y side and the mouth opens towards +Y.`,
	check(part) {
		const [z, x0] = [middle(part, 2), middle(part, 0)];
		const spots = range(-4, 4, 0.25).flatMap((dx) => range(part.min[1] + 8, part.max[1] + 2, 0.25).map((y): [number, number] => [x0 + dx, y]));
		const held = ([x, y]: [number, number], radius: number) => ring("z", [x, y], radius, z, z).filter(part.has).length / 36;
		// The pipe sits where the clip surrounds it best.
		const seat = spots
			.filter((at) => held(at, PIPE / 2 - 0.05) === 0 && !part.has([at[0], at[1], z]))
			.map((at) => ({ at, grip: held(at, PIPE / 2 + 0.75) }))
			.toSorted((a, b) => b.grip - a.grip)[0];
		const names = ["pipe fits", "grip", "mouth", "screw hole", "countersink", "screwdriver"];
		const length = { name: "length", passed: near(part.size[2], 15, 0.15), detail: mm(part.size[2]) };
		const back = range(0, 1, 0.05).flatMap((i) =>
			range(0.05, 0.95, 0.1).map((k): Point => [part.min[0] + i * part.size[0], part.min[1] + 0.05, part.min[2] + k * part.size[2]]),
		);
		const flat = { name: "flat back", passed: share(part, back) * part.size[0] * part.size[2] >= 100 };
		if (!seat) return [length, flat, ...names.map((name) => ({ name, passed: false, detail: "no room for the pipe" }))];
		const [x, y] = seat.at;
		const clear = share(part, ring("z", [x, y], PIPE / 2 - 0.05, part.min[2] + 0.1, part.max[2] - 0.1)) === 0;
		const mouth = Math.min(
			...range(y, part.max[1] - 0.05, 0.1).map((at) => {
				const side = (way: number) => range(0, 20, 0.05).find((t) => part.has([x + way * t, at, z])) ?? Infinity;
				return side(1) + side(-1);
			}),
		);
		const surfaceY = y - PIPE / 2;
		const screw = range(-1, 1, 0.25).find((dx) => share(part, ring("y", [x + dx, z], 2.1, part.min[1] + 0.1, y)) === 0);
		const axis: [number, number] = [x + (screw ?? 0), z];
		// The head is flush with or below the seat: find where 7.6 mm is still clear, then look for the cone under it.
		const head = range(0, surfaceY - part.min[1], 0.1).findLast((t) => share(part, ring("y", axis, 3.8, surfaceY - t, y)) === 0) ?? -1;
		// A hole on its side may have a pointed top, which prints without supports and holds the screw as well.
		const tight = share(part, ring("y", axis, 2.6, part.min[1] + 0.2, part.min[1] + 0.3)) >= 0.8;
		return [
			length,
			flat,
			{ name: "pipe fits", passed: clear },
			{ name: "grip", passed: seat.grip > 0.5, detail: `${Math.round(seat.grip * 360)}° of the pipe` },
			{ name: "mouth", passed: mouth >= 14.8 && mouth <= 18.2, detail: mm(mouth) },
			{ name: "screw hole", passed: screw !== undefined && tight },
			{ name: "countersink", passed: head >= 0 && tight },
			{ name: "screwdriver", passed: share(part, ring("y", axis, 3.5, surfaceY, part.max[1])) === 0 },
		];
	},
};

const PHONE: Point = [78, 160, 11];
const stand: Task = {
	id: "phone-stand",
	pieces: 1,
	brief: `Design a desk stand for a phone. In its case the phone is 78 mm wide, 160 mm tall and 11 mm thick, and weighs 230 g. It stands upright in portrait.
- The phone leans back 60° to 75° from the desk, and rests against a back that reaches at least 70 mm up its length.
- It slides in from above and stands on a ledge. A lip in front keeps it from sliding off, and covers at least the lowest 3 mm of its screen side.
- A straight charging plug, 13 mm wide, 8 mm thick and 30 mm long with its cable, goes into the middle of the phone's lower edge from below while the phone is in the stand. Keep that space free.
- The stand is at most 90 mm wide and 120 mm deep, and doesn't tip over with the phone in it.
It stands on the desk as used, with the front towards −Y, and prints that way without supports.`,
	check(part) {
		const x = middle(part, 0);
		// The phone's own directions: up along its length, and out of its screen.
		const pose = (tilt: number, s: number, t: number) => {
			const [cos, sin] = [Math.cos((tilt * Math.PI) / 180), Math.sin((tilt * Math.PI) / 180)];
			// s is where the plane of its back is, t how far up that plane its lower edge is.
			return ([across, along, out]: Point): Point => [x + across, part.min[1] + s + (t + along) * cos - out * sin, part.min[2] + (t + along) * sin + out * cos];
		};
		const phone = [-39, -26, -13, 0, 13, 26, 39].flatMap((a) =>
			range(0, 90, 3).flatMap((b) => [0.1, PHONE[2] / 2, PHONE[2] - 0.1].map((c): Point => [a, b, c])),
		);
		const hits = (to: (p: Point) => Point) => phone.some((p) => part.has(to(p)));
		const behind = (to: (p: Point) => Point, from: number, until: number) =>
			[-30, -20, 0, 20, 30].some((a) => range(from, until, 2.5).some((b) => part.has(to([a, b, -1.2]))));
		// A little smaller than in the brief, since a channel of exactly its size is fine.
		const plug = block([12.7, 30, 7.7], 1.5).map(([a, b, c]): Point => [a, b - 15.5, c + PHONE[2] / 2]);
		let best: { tilt: number; s: number; t: number; isOpen: boolean; isLow: boolean } | undefined;
		search: for (const tilt of range(60, 75, 1))
			// Steps this small find a slot without any play.
			for (const s of range(-20, part.size[1], 0.15)) {
				// Only where the phone has its back against something is it worth sliding down.
				let t = 90;
				if (!behind(pose(tilt, s, 0), 60, 130) || hits(pose(tilt, s, t))) continue;
				while (t > -5 && !hits(pose(tilt, s, t - 0.5))) t -= 0.5;
				const to = pose(tilt, s, t);
				const lip = [-30, -20, -12, 12, 20, 30].some((a) => range(0.5, 6, 0.5).some((c) => part.has(to([a, 2.8, PHONE[2] + c]))));
				if (t <= -5 || !lip || !behind(to, 65, 80)) continue;
				// It may rest in more than one way, and the plug has to fit in one of them.
				const under = plug.map(to);
				const isOpen = !under.some((p) => p[2] < part.min[2] || part.has(p));
				if (!best || isOpen) best = { tilt, s, t, isOpen, isLow: under.some(([, , z]) => z < part.min[2]) };
				if (isOpen) break search;
			}
		const limits = { name: "footprint", passed: part.size[0] <= 90.1 && part.size[1] <= 120.1, detail: `${mm(part.size[0])} × ${mm(part.size[1])}` };
		if (!best)
			return [
				limits,
				...["holds the phone", "room for the plug", "stands firmly"].map((name) => ({ name, passed: false, detail: "found no way the phone rests in it" })),
			];
		const place = pose(best.tilt, best.s, best.t);
		// A printed part is about a third of the weight of a solid one.
		const weight = (part.volume / 1000) * 1.24 * 0.35;
		const ys: number[] = [];
		const masses: number[] = [];
		for (const px of range(part.min[0] + 1, part.max[0], 2))
			for (const py of range(part.min[1] + 1, part.max[1], 2)) {
				if (part.has([px, py, part.min[2] + 0.1])) ys.push(py);
				for (const pz of range(part.min[2] + 1, part.max[2], 2)) if (part.has([px, py, pz])) masses.push(py);
			}
		const own = masses.reduce((sum, value) => sum + value, 0) / masses.length;
		const balance = (own * weight + place([0, PHONE[1] / 2, PHONE[2] / 2])[1] * 230) / (weight + 230);
		const margin = Math.min(balance - Math.min(...ys), Math.max(...ys) - balance);
		return [
			limits,
			{ name: "holds the phone", passed: true, detail: `leans ${best.tilt}°` },
			{ name: "room for the plug", passed: best.isOpen, ...(best.isLow && { detail: "the plug would go through the desk" }) },
			{ name: "stands firmly", passed: margin >= 5, detail: `balance point ${mm(margin)} inside the base` },
		];
	},
};

const hinge: Task = {
	id: "folding-hinge",
	pieces: 2,
	brief: `Design a hinge that prints in one go, already assembled, and moves after printing without any other parts.
- Two leaves, each 40 mm along X, 30 mm from the axis to its outer edge, and 4 mm thick. They lie flat and open next to each other on the bed, one on each side of the hinge axis, which runs along X in the middle.
- One leaf folds over by 180° until it lies on the other.
- The leaves can't come apart in any direction.
- Keep a gap of 0.25 to 0.6 mm between everything that moves against each other, so that it doesn't fuse.
The whole part is 40 mm long and 60 mm wide, and prints without supports.`,
	check(part, pieces) {
		const size = { name: "outside size", passed: near(part.size[0], 40, 0.3) && near(part.size[1], 60, 0.3), detail: part.size.map(mm).join(" × ") };
		const [a, b] = pieces.toSorted((one, other) => middle(one, 1) - middle(other, 1));
		if (!a || !b || pieces.length !== 2) return [size, ...["gap", "folds", "stays together", "leaf thickness"].map((name) => ({ name, passed: false }))];
		const thickness = [a.min[1] + 5, b.max[1] - 5].map((y) => range(0, 15, 0.05).filter((z) => part.has([middle(part, 0), y, part.min[2] + z])).length * 0.05);
		const meets = (gap: number) => surface(a, -gap).some(b.has) || surface(b, -gap).some(a.has);
		const gap = range(0.05, 1.5, 0.05).find(meets) ?? Infinity;
		const hits = collider(b, a);
		const folds = range(part.min[2] + 2, part.min[2] + 9, 0.25)
			.toSorted((one, other) => Math.abs(one - part.min[2] - 4) - Math.abs(other - part.min[2] - 4))
			.flatMap((z) => [0, -0.25, 0.25].map((dy) => [middle(part, 1) + dy, z] as const))
			// The full turn ends with the leaves on each other, so the last degrees are left to the fit.
			.some(([y, z]) => range(5, 175, 5).every((angle) => !hits(turnX(angle, y, z))));
		const apart = (
			[
				[1, 0, 0],
				[-1, 0, 0],
				[0, 1, 0],
				[0, -1, 0],
				[0, 0, 1],
				[0, 0, -1],
			] as Point[]
		).filter((way) => range(0.5, 3, 0.25).every((t) => !hits(shift(way[0] * t, way[1] * t, way[2] * t))));
		return [
			size,
			{ name: "leaf thickness", passed: thickness.every((value) => near(value, 4, 0.15)), detail: thickness.map(mm).join(", ") },
			{ name: "gap", passed: gap >= 0.25 - 1e-6 && gap <= 0.65, detail: gap === Infinity ? "over 1.5 mm" : mm(gap) },
			{ name: "folds", passed: folds },
			{
				name: "stays together",
				passed: !apart.length,
				...(apart.length && { detail: `slides apart along ${apart.map((way) => way.join(" ")).join(" and ")}` }),
			},
		];
	},
};

export const TASKS = [plate, box, clip, stand, hinge];

/** Every check of a task, always the same ones, whatever is wrong with the part. */
export function grade(task: Task, corners: Float32Array): Check[] {
	const part = createSolid(corners);
	const pieces = piecesOf(corners);
	const problem = unprintable(part);
	return [
		{ name: "closed mesh", passed: isClosed(corners) },
		{ name: "separate pieces", passed: pieces.length === task.pieces, detail: `${pieces.length} of ${task.pieces}` },
		{ name: "prints without supports", passed: !problem, ...(problem && { detail: problem }) },
		...task.check(part, pieces),
	];
}

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Reference } from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import { openCad, run } from "./cad.ts";
import { createQueue } from "./designs.ts";
import { Refused } from "./portable.ts";
import { stlCorners } from "./project.ts";

const directory = join(DATA_DIR, "references");
export const MAX_STEP = 16 * 1024 * 1024;
const convert = createQueue();
const dimensions = ["width", "depth", "height"] as const;
type Imported = Pick<Reference, (typeof dimensions)[number]> & { mesh: string };

/** A board drawn standing on its long edge, as many files have it, laid flat. Anything less flat stays as it was drawn. */
function layFlat(corners: Float32Array, size: number[]) {
	const thin = size.indexOf(Math.min(...size));
	if (thin === 2 || size.some((mm, axis) => axis !== thin && mm < 3 * size[thin]!)) return;
	for (let i = 0; i < corners.length; i += 3) {
		const [x, y, z] = [corners[i]!, corners[i + 1]!, corners[i + 2]!];
		corners.set(thin ? [x, -z, y] : [y, z, x], i);
	}
}

// Discard the STEP origin and all file metadata. The part position in the project is its minimum XYZ corner.
function normalize(stl: Buffer): Imported {
	const corners = stlCorners(stl);
	const extent = () => {
		const low = [Infinity, Infinity, Infinity];
		const high = [-Infinity, -Infinity, -Infinity];
		for (let i = 0; i < corners.length; i++) {
			const axis = i % 3;
			low[axis] = Math.min(low[axis], corners[i]);
			high[axis] = Math.max(high[axis], corners[i]);
		}
		return { low, size: high.map((value, i) => Number((value - low[i]).toFixed(4))) };
	};
	layFlat(corners, extent().size);
	const { low, size } = extent();
	const [width, depth, height] = size;
	if (![width, depth, height].every((mm) => mm > 0 && mm <= 10000)) throw new Error("Invalid reference dimensions");
	stl.fill(0, 0, 80);
	for (let i = 0; i < corners.length; i += 9) {
		const start = 84 + 50 * (i / 9) + 12;
		for (let n = 0; n < 9; n++) stl.writeFloatLE(corners[i + n] - low[n % 3], start + 4 * n);
	}
	return { mesh: createHash("sha256").update(stl).digest("hex"), width, depth, height };
}

/** A temporary CAD process sees just this upload. Only the normalized mesh and its dimensions survive. */
export async function importReference(file: FormDataEntryValue | null): Promise<Imported> {
	if (!(file instanceof File) || !/\.st(?:e)?p$/i.test(file.name) || !file.size || file.size > MAX_STEP) throw new Refused("Choose a STEP file up to 16 MB.");
	if (!/^\s*ISO-10303-21\s*;/i.test(await file.slice(0, 256).text())) throw new Refused("Choose a valid STEP file.");
	return convert(async () => {
		await mkdir(directory, { recursive: true });
		const folder = await mkdtemp(join(directory, ".import-"));
		const source = join(folder, "input.step");
		const output = join(folder, "model.stl");
		try {
			await writeFile(source, file.stream());
			const client = await openCad([folder]);
			try {
				await run(client, "open", { path: source });
				await run(client, "export", { path: output });
			} finally {
				await client.close();
			}
			if ((await stat(output)).size > MAX_STEP) throw new Refused("The reference mesh exceeds 16 MB. Simplify the STEP file.");
			const stl = await readFile(output);
			const info = normalize(stl);
			await rm(source);
			await writeFile(output, stl);
			await writeFile(join(folder, "size.json"), JSON.stringify(info));
			try {
				await rename(folder, join(directory, info.mesh));
			} catch (error) {
				// An identical upload is already present and immutable.
				if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
			}
			return info;
		} catch (error) {
			if (error instanceof Refused) throw error;
			throw new Refused("Could not read the STEP model. Check that it contains 3D geometry.");
		} finally {
			await rm(folder, { recursive: true, force: true });
		}
	});
}

export function referenceMesh(mesh: string) {
	if (!/^[a-f0-9]{64}$/.test(mesh)) throw new Refused("Invalid reference.");
	return readFile(join(directory, mesh, "model.stl")).catch((error) => {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return undefined;
	});
}

export async function verifyReference(reference: Reference) {
	if (!reference.mesh) return;
	const path = join(directory, reference.mesh);
	const info = await readFile(join(path, "size.json"), "utf8")
		.then((text) => JSON.parse(text) as Imported)
		.catch(() => undefined);
	if (!info || info.mesh !== reference.mesh) throw new Refused("Upload this STEP reference in this studio first.");
	if (dimensions.some((axis) => reference[axis] !== info[axis])) throw new Refused("Keep the dimensions of the imported STEP reference.");
}

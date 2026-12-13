import { inflateRawSync } from "node:zlib";

type Entry = { name: string; method: number; crc: number; compressed: Buffer; size: number };

/** The files in a ZIP archive, still compressed. Reads what the release and design files here use: no ZIP64, no encryption. */
export function zipEntries(zip: Buffer): Entry[] {
	const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
	if (end < 0) throw new Error("Not a ZIP archive");
	const entries: Entry[] = [];
	let at = zip.readUInt32LE(end + 16);
	for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
		if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error("The ZIP archive is damaged");
		const [nameLength, extraLength, commentLength] = [zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32)];
		const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
		const local = zip.readUInt32LE(at + 42);
		const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
		const compressed = zip.subarray(start, start + zip.readUInt32LE(at + 20));
		if (!name.endsWith("/")) {
			entries.push({ name, method: zip.readUInt16LE(at + 10), crc: zip.readUInt32LE(at + 16), compressed, size: zip.readUInt32LE(at + 24) });
		}
		at += 46 + nameLength + extraLength + commentLength;
	}
	return entries;
}

export function unzip({ name, method, compressed, size }: Entry, limit = Infinity): Buffer {
	if (size > limit) throw new Error(`${name} is too large`);
	if (method !== 0 && method !== 8) throw new Error(`${name} uses an unknown compression`);
	return method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: Math.max(size, 1) });
}

/** The same compressed data as a gzip file, which saves compressing a large file again. */
export function asGzip({ method, crc, compressed, size }: Entry): Buffer | undefined {
	if (method !== 8) return undefined;
	const trailer = Buffer.alloc(8);
	trailer.writeUInt32LE(crc, 0);
	trailer.writeUInt32LE(size, 4);
	return Buffer.concat([Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255]), compressed, trailer]);
}

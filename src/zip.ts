import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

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

/** Reads files by name from a ZIP archive, `limit` bytes at most in all. */
export function zipReader(zip: Buffer, limit: number): (name: string) => Buffer {
	const entries = zipEntries(zip);
	let left = limit;
	return (name) => {
		const entry = entries.find((entry) => entry.name === name);
		if (!entry) throw new Error(`${name} is missing`);
		const data = unzip(entry, left);
		left -= data.length;
		return data;
	};
}

/** The same compressed data as a gzip file, which saves compressing a large file again. */
export function asGzip({ method, crc, compressed, size }: Entry): Buffer | undefined {
	if (method !== 8) return undefined;
	const trailer = Buffer.alloc(8);
	trailer.writeUInt32LE(crc, 0);
	trailer.writeUInt32LE(size, 4);
	return Buffer.concat([Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255]), compressed, trailer]);
}

export function zipFiles(files: Record<string, string | Uint8Array>): Buffer {
	const parts: Buffer[] = [];
	const directory: Buffer[] = [];
	let at = 0;
	for (const [path, content] of Object.entries(files)) {
		const [name, data] = [Buffer.from(path), Buffer.from(content)];
		const compressed = deflateRawSync(data);
		const common = Buffer.alloc(26);
		common.writeUInt16LE(20, 0);
		common.writeUInt16LE(0x0800, 2); // UTF-8 names
		common.writeUInt16LE(8, 4);
		common.writeUInt16LE(0x21, 8); // 1 January 1980
		common.writeUInt32LE(crc32(data), 10);
		common.writeUInt32LE(compressed.length, 14);
		common.writeUInt32LE(data.length, 18);
		common.writeUInt16LE(name.length, 22);
		const start = Buffer.from([0x50, 0x4b, 3, 4]);
		parts.push(start, common, name, compressed);
		const rest = Buffer.alloc(14);
		rest.writeUInt32LE(at, 10);
		directory.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), common, rest, name);
		at += 30 + name.length + compressed.length;
	}
	const entries = Buffer.concat(directory);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	const count = Object.keys(files).length;
	end.writeUInt16LE(count, 8);
	end.writeUInt16LE(count, 10);
	end.writeUInt32LE(entries.length, 12);
	end.writeUInt32LE(at, 16);
	return Buffer.concat([...parts, entries, end]);
}

// Designs kept in this browser. They look like the studio's own, with `blob:` addresses, so every view shows both.
import type { Design, DesignVersion } from "../../src/api.ts";
import { type DesignSource, portable } from "../../src/portable.ts";
import { newId } from "./insecure.ts";

/** Bytes, because a private window in Safari stores no `Blob`. */
type StoredVersion = Pick<DesignVersion, "number" | "note" | "createdAt" | "size"> & { source: DesignSource; stl: Uint8Array<ArrayBuffer>; picture: Uint8Array<ArrayBuffer> | null };
type Stored = Pick<Design, "id" | "name" | "kind"> & { versions: StoredVersion[] };

export const isLocal = (id: string) => id.startsWith("local-");

const done = <T>(request: IDBRequest<T>) =>
	new Promise<T>((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});

let opening: Promise<IDBDatabase> | undefined;
function database(): Promise<IDBDatabase> {
	opening ??= new Promise<IDBDatabase>((resolve, reject) => {
		const library = document.documentElement.dataset.workspace ?? document.documentElement.dataset.library;
		const request = indexedDB.open(library && library !== "guest" ? "brozzle-" + library : "brozzle", 1);
		request.onupgradeneeded = () => void request.result.createObjectStore("designs", { keyPath: "id" });
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(new Error("This browser keeps no designs, maybe because the window is private."));
	});
	return opening;
}

/** `work` runs in one transaction, so two tabs can't take the same version number. */
async function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => Promise<T>): Promise<T> {
	const transaction = (await database()).transaction("designs", mode);
	const finished = new Promise<void>((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onabort = () => reject(transaction.error ?? new Error("This browser has no room for the design."));
	});
	finished.catch(() => undefined);
	const result = await work(transaction.objectStore("designs"));
	await finished;
	return result;
}

/** Addresses stay the same while the page is open, so that pictures don't load again. */
const addresses = new Map<string, string>();
const address = (key: string, data: () => Blob) => {
	const url = addresses.get(key) ?? URL.createObjectURL(data());
	addresses.set(key, url);
	return url;
};

export async function localDesigns(): Promise<Design[]> {
	if (typeof indexedDB === "undefined") return [];
	const stored = await transact("readonly", (store) => done<Stored[]>(store.getAll())).catch(() => []);
	return stored
		.map(({ id, name, kind, versions }) => ({
			id,
			name,
			kind,
			versions: versions
				.map(({ source, stl, picture, ...version }): DesignVersion => {
					const key = `${id}/${version.number}`;
					return {
						...version,
						pictures: picture ? [address(`${key}.png`, () => new Blob([picture], { type: "image/png" }))] : [],
						stl: address(`${key}.stl`, () => new Blob([stl], { type: "model/stl" })),
						source: address(`${key}.json`, () => new Blob([JSON.stringify(source)], { type: "application/json" })),
						libraryFileId: null,
					};
				})
				.reverse(),
		}))
		.sort((a, b) => b.versions[0]!.createdAt.localeCompare(a.versions[0]!.createdAt));
}

export type NewLocal = { design: string | null; base: number | null; anyway: boolean; name: string; kind: Design["kind"]; note: string; source: DesignSource; stl: Uint8Array<ArrayBuffer>; size: DesignVersion["size"]; picture: Blob | null };
export class StaleLocal extends Error {}

export async function saveLocal({ design, base, anyway, name, kind, ...version }: NewLocal): Promise<{ design: string; version: number }> {
	// Read before the transaction, which ends by itself while something else is awaited.
	const picture = version.picture && new Uint8Array(await version.picture.arrayBuffer());
	return transact("readwrite", async (store) => {
		const known = design === null ? undefined : await done<Stored | undefined>(store.get(design));
		const newest = known?.versions.at(-1)?.number ?? 0;
		if (known && newest !== base && !anyway) throw new StaleLocal(`v${newest} was saved since you opened v${base}.`);
		const id = known?.id ?? `local-${newId()}`;
		const stored: Stored = {
			id,
			name,
			kind,
			versions: [...(known?.versions ?? []), { ...version, picture, source: portable(version.source), number: newest + 1, createdAt: new Date().toISOString() }],
		};
		await done(store.put(stored));
		return { design: id, version: newest + 1 };
	});
}

export const deleteLocal = (id: string) => transact("readwrite", (store) => done(store.delete(id)));

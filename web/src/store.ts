// Designs kept in this browser. They look like the studio's own, with `blob:` addresses, so every view shows both.
import type { Design, DesignVersion, GoRequest, Plate } from "../../src/api.ts";
import { currentOf, goneTo } from "../../src/history.ts";
import { designKind, type DesignSource, portable } from "../../src/portable.ts";
import { newId } from "./insecure.ts";

/** Bytes, because a private window in Safari stores no `Blob`. */
type StoredVersion = Pick<DesignVersion, "number" | "from" | "note" | "createdAt" | "size" | "paint"> & {
	source: DesignSource;
	stl: Uint8Array<ArrayBuffer>;
	picture: Uint8Array<ArrayBuffer> | null;
	plates?: (Omit<Plate, "stl" | "picture"> & Pick<StoredVersion, "stl" | "picture">)[];
};
type Stored = Pick<Design, "id" | "name" | "kind" | "current" | "tip"> & { versions: StoredVersion[] };

export const isLocal = (id: string) => id.startsWith("local-");

const done = <T>(request: IDBRequest<T>) =>
	new Promise<T>((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});

/**
 * The public site used to have accounts, each signed in to its own library here, named by its 64-digit account ID.
 * Their designs move into the one library, keeping their IDs, and each old library goes once its designs are in.
 */
async function mergeAccountLibraries(into: IDBDatabase) {
	const names = ((await indexedDB.databases?.()) ?? []).flatMap(({ name }) => (name && /^brozzle-[a-f0-9]{64}$/.test(name) ? [name] : []));
	for (const name of names) {
		const from = await done(indexedDB.open(name));
		const designs = from.objectStoreNames.contains("designs") ? await done<Stored[]>(from.transaction("designs").objectStore("designs").getAll()) : [];
		from.close();
		const transaction = into.transaction("designs", "readwrite");
		// A design already here came from this library in another tab. Keep that copy.
		for (const design of designs) transaction.objectStore("designs").add(design).onerror = (event) => event.preventDefault();
		await new Promise((resolve, reject) => {
			transaction.oncomplete = resolve;
			transaction.onabort = () => reject(transaction.error);
		});
		indexedDB.deleteDatabase(name);
	}
}

let opening: Promise<IDBDatabase> | undefined;
function database(): Promise<IDBDatabase> {
	opening ??= new Promise<IDBDatabase>((resolve, reject) => {
		const workspace = document.documentElement.dataset.workspace;
		const request = indexedDB.open(workspace ? "brozzle-" + workspace : "brozzle", 1);
		request.onupgradeneeded = () => void request.result.createObjectStore("designs", { keyPath: "id" });
		// A failed merge leaves the old library in place for the next visit.
		request.onsuccess = () =>
			resolve(
				document.documentElement.dataset.library
					? mergeAccountLibraries(request.result).then(
							() => request.result,
							() => request.result,
						)
					: request.result,
			);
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
		.map(({ id, kind, versions, ...design }) => ({
			...design,
			id,
			kind: designKind(kind),
			versions: versions
				.map(({ source, stl, picture, plates, ...version }): DesignVersion => {
					const key = `${id}/${version.number}`;
					const stlAt = (key: string, stl: StoredVersion["stl"]) => address(`${key}.stl`, () => new Blob([stl], { type: "model/stl" }));
					const pictureAt = (key: string, picture: Uint8Array<ArrayBuffer>) => address(`${key}.png`, () => new Blob([picture], { type: "image/png" }));
					return {
						...version,
						...(plates && {
							plates: plates.map(({ stl, picture, ...plate }) => {
								const own = `${key}/plate-${plate.number}`;
								return { ...plate, stl: stlAt(own, stl), picture: picture && pictureAt(own, picture) };
							}),
						}),
						pictures: picture ? [pictureAt(key, picture)] : [],
						stl: stlAt(key, stl),
						source: address(`${key}.json`, () => new Blob([JSON.stringify(source)], { type: "application/json" })),
						libraryFileId: null,
					};
				})
				.reverse(),
		}))
		.sort((a, b) => b.versions[0]!.createdAt.localeCompare(a.versions[0]!.createdAt));
}

export type NewLocal = Pick<StoredVersion, "note" | "source" | "stl" | "size" | "picture" | "plates" | "paint"> & {
	design: string | null;
	base: number | null;
	newest: number | null;
	anyway: boolean;
	name: string;
	kind: Design["kind"];
};
export class StaleLocal extends Error {}

export async function saveLocal({ design, base, newest: seen, anyway, name, kind, ...version }: NewLocal): Promise<{ design: string; version: number }> {
	return transact("readwrite", async (store) => {
		const known = design === null ? undefined : await done<Stored | undefined>(store.get(design));
		const newest = known?.versions.at(-1)?.number ?? 0;
		if (known && newest !== seen && !anyway) throw new StaleLocal(`v${newest} was saved since you opened v${base}.`);
		const id = known?.id ?? `local-${newId()}`;
		const stored: Stored = {
			id,
			name,
			kind,
			current: newest + 1,
			tip: newest + 1,
			versions: [
				...(known?.versions ?? []),
				{
					...version,
					source: portable(version.source),
					number: newest + 1,
					...(known && { from: base ?? currentOf(known) }),
					createdAt: new Date().toISOString(),
				},
			],
		};
		await done(store.put(stored));
		return { design: id, version: newest + 1 };
	});
}

/** Puts a design on another of its versions. The pages always name it by its number. */
export const goLocal = ({ design: id, to }: GoRequest) =>
	transact("readwrite", async (store) => {
		const design = await done<Stored | undefined>(store.get(id));
		if (design && typeof to === "number") await done(store.put({ ...design, ...goneTo(design, to) }));
	});

export const deleteLocal = (id: string) => transact("readwrite", (store) => done(store.delete(id)));

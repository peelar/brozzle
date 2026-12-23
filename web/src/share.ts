// A design as a link or a file. The link carries the whole design after the #, which browsers don't send to the server.
import { readShare, type Share } from "../../src/portable.ts";

/** Chat apps cut or refuse longer links. */
export const MAX_LINK = 30_000;
const MAX_TEXT = 4 * 1024 * 1024;

const through = async (data: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream, limit = Infinity) => {
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let size = 0;
	for (const reader = new Blob([data]).stream().pipeThrough(stream).getReader(); ;) {
		const { done, value } = await reader.read();
		if (done) return new Uint8Array(await new Blob(chunks).arrayBuffer());
		chunks.push(value as Uint8Array<ArrayBuffer>);
		if ((size += value.length) > limit) throw new Error("The design in this link is too large.");
	}
};

export async function shareLink(share: Share, page: string): Promise<string | undefined> {
	const encoded = new TextEncoder().encode(JSON.stringify(share));
	if (encoded.byteLength > MAX_TEXT) return undefined;
	const data = await through(encoded, new CompressionStream("deflate-raw"));
	if (data.length * 1.4 > MAX_LINK) return undefined;
	const text = btoa(Array.from(data, (byte) => String.fromCharCode(byte)).join(""));
	return `${new URL(page, location.href).href}#${text.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;
}

export async function readLink(hash: string): Promise<Share> {
	let text: string;
	try {
		const data = Uint8Array.from(atob(hash.replace(/^#/, "").replaceAll("-", "+").replaceAll("_", "/")), (letter) => letter.charCodeAt(0));
		text = new TextDecoder().decode(await through(data, new DecompressionStream("deflate-raw"), MAX_TEXT));
	} catch (error) {
		throw new Error((error as Error).message.includes("too large") ? (error as Error).message : "This link is incomplete. Copy all of it.");
	}
	return readShare(text);
}

/** Without line breaks, which would double the size of a mesh. */
export const shareFile = (share: Share) =>
	new File([JSON.stringify(share)], `${share.name.replace(/[^\p{L}\p{N} ._-]+/gu, "").trim() || "design"}.brozzle.json`, {
		type: "application/json",
	});

// Web Push straight from the studio to the browsers that turned notifications on, with no Brozzle service between them.
// The studio signs each push with a key pair of its own (VAPID, RFC 8292) and encrypts it for the browser (RFC 8291),
// so the browser's push service carries it without reading it.
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, type JsonWebKeyInput, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, writeSecret } from "./auth.ts";
import { Refused } from "./portable.ts";

const FILE = join(DATA_DIR, "push.json");
/** Who runs the push sender, which push services may contact. The studio has no address of its own to give. */
const CONTACT = "https://github.com/peelar/brozzle";

/** A browser that turned notifications on. `session` is its sign-in, which ends them. */
export type Device = { endpoint: string; p256dh: string; auth: string; session: string; name: string; at: string };
type Store = { vapid: { publicKey: string; privateKey: JsonWebKeyInput["key"] }; devices: Device[] };

function load(): Store {
	try {
		return JSON.parse(readFileSync(FILE, "utf8")) as Store;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	const { x, y } = publicKey.export({ format: "jwk" });
	const raw = Buffer.concat([Buffer.from([4]), Buffer.from(x!, "base64url"), Buffer.from(y!, "base64url")]);
	const store: Store = { vapid: { publicKey: raw.toString("base64url"), privateKey: privateKey.export({ format: "jwk" }) }, devices: [] };
	writeSecret(FILE, store);
	return store;
}

/** The studio's public key, which a browser subscribes with. */
export const publicKey = () => load().vapid.publicKey;

export function addDevice(input: unknown, session: string, name: string): void {
	const { endpoint, keys } = (input ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
	const url = typeof endpoint === "string" ? URL.parse(endpoint) : null;
	const p256dh = typeof keys?.p256dh === "string" ? Buffer.from(keys.p256dh, "base64url") : undefined;
	const auth = typeof keys?.auth === "string" ? Buffer.from(keys.auth, "base64url") : undefined;
	if (url?.protocol !== "https:" || url.href.length > 2048 || p256dh?.length !== 65 || auth?.length !== 16)
		throw new Refused("This browser gave no push subscription the studio can use.");
	const store = load();
	const device = { endpoint: url.href, p256dh: p256dh.toString("base64url"), auth: auth.toString("base64url"), session, name, at: new Date().toISOString() };
	writeSecret(FILE, { ...store, devices: [...store.devices.filter((known) => known.endpoint !== device.endpoint), device] });
}

/** Without an endpoint, every device of that sign-in. */
export function removeDevices(which: { endpoint?: unknown; session?: string }): void {
	const store = load();
	const kept = store.devices.filter(({ endpoint, session }) => endpoint !== which.endpoint && session !== which.session);
	if (kept.length !== store.devices.length) writeSecret(FILE, { ...store, devices: kept });
}

/** The push message for one browser, encrypted with aes128gcm in one record (RFC 8188 and 8291). */
export function encrypt(payload: Buffer, { p256dh, auth }: Pick<Device, "p256dh" | "auth">, salt = randomBytes(16), key?: Buffer): Buffer {
	const theirs = Buffer.from(p256dh, "base64url");
	const ecdh = createECDH("prime256v1");
	if (key) ecdh.setPrivateKey(key);
	const ours = key ? ecdh.getPublicKey() : ecdh.generateKeys();
	const hkdf = (key: Buffer, secret: Buffer, info: Buffer, length: number) => Buffer.from(hkdfSync("sha256", secret, key, info, length));
	const ikm = hkdf(Buffer.from(auth, "base64url"), ecdh.computeSecret(theirs), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, ours]), 32);
	const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
	const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
	const cipher = createCipheriv("aes-128-gcm", cek, nonce);
	// The last record ends with 2, and needs no padding.
	const sealed = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
	const header = Buffer.alloc(21);
	salt.copy(header);
	header.writeUInt32BE(4096, 16);
	header.writeUInt8(ours.length, 20);
	return Buffer.concat([header, ours, sealed]);
}

/** Proves to the push service that the studio, which the browser subscribed with, sends this. */
function vapid(endpoint: string, { publicKey, privateKey }: Store["vapid"]): string {
	const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
	const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: CONTACT })}`;
	const signature = sign("sha256", Buffer.from(unsigned), { key: createPrivateKey({ key: privateKey, format: "jwk" }), dsaEncoding: "ieee-p1363" });
	return `vapid t=${unsigned}.${signature.toString("base64url")}, k=${publicKey}`;
}

/** What the service worker shows. A push service takes about 4 KB, so a picture goes by its address. */
export type Notice = { title: string; body: string; url: string; tag: string; alert?: string; urgent?: boolean };

/**
 * Sends a notice to every device, or those `to` picks. Forgets the devices whose push service says they are gone.
 * Resolves with how many took it.
 */
export async function push(notice: Notice, to: (device: Device) => boolean = () => true): Promise<number> {
	const store = load();
	const body = Buffer.from(JSON.stringify(notice));
	const results = await Promise.all(
		store.devices.filter(to).map(async (device) => {
			try {
				const response = await fetch(device.endpoint, {
					method: "POST",
					redirect: "error",
					signal: AbortSignal.timeout(15_000),
					headers: {
						Authorization: vapid(device.endpoint, store.vapid),
						"Content-Encoding": "aes128gcm",
						"Content-Type": "application/octet-stream",
						TTL: String(notice.urgent ? 3600 : 24 * 3600),
						Urgency: notice.urgent ? "high" : "normal",
					},
					body: new Uint8Array(encrypt(body, device)),
				});
				if (response.status === 404 || response.status === 410) removeDevices({ endpoint: device.endpoint });
				else if (!response.ok) console.error(`A push service refused a notification: ${response.status}`);
				return response.ok;
			} catch (error) {
				// The endpoint holds the device's token, so it stays out of the log.
				console.error("A notification didn't reach its push service:", (error as Error).name);
				return false;
			}
		}),
	);
	return results.filter(Boolean).length;
}

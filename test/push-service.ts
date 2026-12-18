// A browser's push service that exists only here: it takes the studio's pushes over HTTPS, checks their VAPID
// signature, and reads them with the keys of the browser that subscribed.
import { execFileSync } from "node:child_process";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Notice } from "../src/push.ts";

export type Received = Notice & { signedFor: string; urgency: string };

export async function createPushService() {
	const folder = mkdtempSync(join(tmpdir(), "push-"));
	execFileSync(
		"openssl",
		["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "key.pem", "-out", "cert.pem", "-days", "2"].concat([
			"-subj",
			"/CN=push",
			"-addext",
			"subjectAltName=IP:127.0.0.1",
		]),
		{ cwd: folder, stdio: "ignore" },
	);
	const browser = createECDH("prime256v1");
	const p256dh = browser.generateKeys();
	const auth = randomBytes(16);
	const service = {
		/** For NODE_EXTRA_CA_CERTS of the studio, which then trusts this service. */
		ca: join(folder, "cert.pem"),
		received: [] as Received[],
		/** What it answers, 201 as a push service does when it took the push. */
		status: 201,
		subscription: { endpoint: "", keys: { p256dh: p256dh.toString("base64url"), auth: auth.toString("base64url") } },
		close: () => new Promise((resolve) => server.close(resolve)),
	};

	function read(body: Buffer): Notice {
		const salt = body.subarray(0, 16);
		const sender = body.subarray(21, 21 + body[20]!);
		const hkdf = (key: Buffer, secret: Buffer, info: string | Buffer, length: number) =>
			Buffer.from(hkdfSync("sha256", secret, key, typeof info === "string" ? Buffer.from(info) : info, length));
		const ikm = hkdf(auth, browser.computeSecret(sender), Buffer.concat([Buffer.from("WebPush: info\0"), p256dh, sender]), 32);
		const decipher = createDecipheriv("aes-128-gcm", hkdf(salt, ikm, "Content-Encoding: aes128gcm\0", 16), hkdf(salt, ikm, "Content-Encoding: nonce\0", 12));
		const sealed = body.subarray(21 + body[20]!);
		decipher.setAuthTag(sealed.subarray(-16));
		const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
		return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
	}
	/** The audience a valid VAPID token names. */
	function signer(header = ""): string {
		const [, token, key] = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(header) ?? [];
		const [head, claims, signature] = token!.split(".");
		const raw = Buffer.from(key!, "base64url");
		const publicKey = createPublicKey({
			key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") },
			format: "jwk",
		});
		const isValid = verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"));
		if (!isValid) throw new Error("The VAPID signature doesn't hold");
		return JSON.parse(Buffer.from(claims!, "base64url").toString()).aud;
	}

	const server = createServer({ key: readFileSync(join(folder, "key.pem")), cert: readFileSync(join(folder, "cert.pem")) }, async (request, response) => {
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk as Buffer);
		if (request.headers["content-encoding"] !== "aes128gcm") return void response.writeHead(400).end();
		service.received.push({ ...read(Buffer.concat(chunks)), signedFor: signer(request.headers.authorization), urgency: String(request.headers.urgency) });
		response.writeHead(service.status).end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	service.subscription.endpoint = `https://127.0.0.1:${(server.address() as AddressInfo).port}/push/browser-1`;
	return service;
}

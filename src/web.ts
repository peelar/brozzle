import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import type { Engines } from "./api.ts";
import pins from "./engines.json" with { type: "json" };
import { STUDIO_ROOT } from "./runtime.ts";

const WEB = join(STUDIO_ROOT, "web/dist");
/** What `bun run engines` installed. */
export const ENGINES = process.env.ENGINES_DIR ?? join(STUDIO_ROOT, "engines");

export const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript",
	".mjs": "text/javascript",
	".css": "text/css",
	".svg": "image/svg+xml",
	".png": "image/png",
	".json": "application/json",
	".webmanifest": "application/manifest+json",
	".wasm": "application/wasm",
	".woff2": "font/woff2",
	".woff": "font/woff",
	".otf": "font/otf",
	".ttf": "font/ttf",
	".stl": "model/stl",
	".txt": "text/plain; charset=utf-8",
};
export const FOREVER = "private, max-age=31536000, immutable";

/** `blob:` is a design kept in the browser. */
export const PAGE = [
	"default-src 'self'",
	"script-src 'self' 'wasm-unsafe-eval'",
	"connect-src 'self' blob:",
	"img-src 'self' blob:",
	"style-src 'self' 'unsafe-inline'",
	"object-src 'none'",
	"base-uri 'self'",
	"frame-ancestors 'none'",
].join("; ");
/** The service worker shows an alert's picture, which it fetched with the browser's sign-in, as a `data:` URL. */
const WORKER = PAGE.replace("img-src 'self' blob:", "img-src 'self' blob: data:");

/** Engines may load their own files and nothing else: not the studio's API, and no other site. */
export function enginePolicy(host: string, html: string): string {
	const inline = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
		([, script]) => `'sha256-${createHash("sha256").update(script!).digest("base64")}'`,
	);
	return [
		"default-src 'self' data: blob:",
		`script-src 'self' 'wasm-unsafe-eval' ${inline.join(" ")}`.trim(),
		`connect-src ${/^[\w.:[\]-]+$/.test(host) ? `${host}/engines/` : "'none'"} data: blob:`,
		"style-src 'self' 'unsafe-inline'",
		"worker-src 'self' blob:",
		"object-src 'none'",
		"form-action 'none'",
		"base-uri 'self'",
		"frame-ancestors 'self'",
	].join("; ");
}

function headers(path: string, caching: string, policy = path.endsWith("/sw.js") ? WORKER : PAGE) {
	return {
		"Content-Type": TYPES[extname(path)] ?? "application/octet-stream",
		"Cache-Control": caching,
		"X-Content-Type-Options": "nosniff",
		"Content-Security-Policy": policy,
	};
}

export function sendFile(response: ServerResponse, path: string, data: Buffer, caching: string): void {
	response.writeHead(200, { ...headers(path, caching), "Content-Length": data.length }).end(data);
}

export async function installed(): Promise<Engines> {
	const folders = new Set(await readdir(ENGINES).catch(() => []));
	return Object.fromEntries(
		Object.entries(pins).flatMap(([id, { name, version, license, source, entry }]) =>
			folders.has(id) ? [[id, { name, version, license, source, entry }]] : [],
		),
	);
}

/** Answers a request below /engines/. A missing file is a 404, never the page, so that nobody runs HTML as an engine. */
async function engine(pathname: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
	const missing = () => void response.writeHead(404, { "Content-Type": "application/json" }).end('{"error":"Not found"}');
	if (pathname === "/engines/index.json") {
		return void response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-cache" }).end(JSON.stringify(await installed()));
	}
	if (!/^\/engines(?:\/[\w-][\w.-]*)+$/.test(pathname)) return missing();
	const path = join(ENGINES, pathname.slice("/engines/".length));
	const isFile = async (path: string) => {
		const found = await stat(path).catch(() => undefined);
		return found?.isFile() ? found : undefined;
	};
	const plain = await isFile(path);
	const found = plain ?? (await isFile(`${path}.gz`));
	if (!found) return missing();

	// The names stay the same when an engine is updated, so the browser asks each time.
	const etag = `"${found.size.toString(36)}-${Math.round(found.mtimeMs).toString(36)}"`;
	const html = extname(path) === ".html" ? await readFile(path, "utf8") : "";
	const common = { ...headers(path, "no-cache", enginePolicy(request.headers.host ?? "", html)), ETag: etag, Vary: "Accept-Encoding" };
	if (request.headers["if-none-match"] === etag) return void response.writeHead(304, common).end();
	if (plain) {
		response.writeHead(200, { ...common, "Content-Length": plain.size });
		return pipeline(createReadStream(path), response);
	}
	const file = createReadStream(`${path}.gz`);
	if (!/\bgzip\b/.test(String(request.headers["accept-encoding"]))) {
		response.writeHead(200, common);
		return pipeline(file, createGunzip(), response);
	}
	response.writeHead(200, { ...common, "Content-Encoding": "gzip", "Content-Length": found.size });
	return pipeline(file, response);
}

/** The web app and the engines it runs. Every address that isn't a file is a page of the app. */
export async function serveWeb(pathname: string, request: IncomingMessage, response: ServerResponse, workspace?: string, diagnostics = false): Promise<void> {
	if (pathname.startsWith("/engines/")) {
		return engine(pathname, request, response).catch((error) => {
			// The browser went away during a large download.
			if (error.code !== "ERR_STREAM_PREMATURE_CLOSE") throw error;
		});
	}
	const path = /^(\/[\w-][\w.-]*)+$/.test(pathname) ? pathname : "/index.html";
	if (path.startsWith("/assets/") && /\.(js|css|wasm)$/.test(path)) {
		response.setHeader("Vary", "Accept-Encoding");
		if (request.headers["accept-encoding"]?.split(",").some((coding) => coding.trim() === "br")) {
			const compressed = await readFile(join(WEB, path + ".br")).catch(() => undefined);
			if (compressed) {
				response.setHeader("Content-Encoding", "br");
				return sendFile(response, path, compressed, FOREVER);
			}
		}
	}
	const data = await readFile(join(WEB, path)).catch(() => undefined);
	if (data && path !== "/index.html") return sendFile(response, path, data, path.startsWith("/assets/") ? FOREVER : "no-cache");
	const html = await readFile(join(WEB, "index.html"), "utf8");
	const page = workspace ? html.replace("<html ", `<html data-workspace="${workspace}"${diagnostics ? ' data-diagnostics="on"' : ""} `) : html;
	return sendFile(response, "index.html", Buffer.from(page), "no-store");
}

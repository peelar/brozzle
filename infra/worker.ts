import type { DurableObjectNamespace } from "@cloudflare/workers-types";
import { tokenOf } from "./accounts.ts";
export { Accounts } from "./accounts.ts";
import manifest from "./manifest.json" with { type: "json" };

type File = { chunks: string[]; gzip: boolean; policy: string; type: string; etag: string };
const files: Record<string, File> = manifest;
type Env = { ACCOUNTS: DurableObjectNamespace; ASSETS: { fetch(url: string): Promise<Response> } };

// Read one chunk at a time. The editor alone can exceed the isolate's memory limit when expanded.
function stream(file: File, origin: string, env: Env) {
	let part = 0;
	let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;
	return new ReadableStream<Uint8Array<ArrayBuffer>>({
		async pull(controller) {
			while (true) {
				if (!reader) {
					const name = file.chunks[part++];
					if (!name) return controller.close();
					const response = await env.ASSETS.fetch(`${origin}/${name}`);
					if (!response.ok || !response.body) throw new Error("Missing studio asset");
					reader = response.body.getReader();
				}
				const result = await reader.read();
				if (!result.done) return controller.enqueue(result.value);
				reader = undefined;
			}
		},
		cancel(reason) { return reader?.cancel(reason); },
	});
}

export default {
	async fetch(request: Request, env: Env) {
		const { pathname, origin } = new URL(request.url);
		const accounts = () => env.ACCOUNTS.getByName("studio");
		if (pathname.startsWith("/account/")) {
			try {
				return await accounts().fetch(request as never) as unknown as Response;
			} catch {
				return Response.json({ error: "Account service unavailable. Try again shortly." }, { status: 503 });
			}
		}
		if (request.method !== "GET" && request.method !== "HEAD")
			return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
		// Never forward requests to a user's studio, even if a link contains a private address.
		if (/^\/api(?:\/|$)/.test(pathname)) return new Response(null, { status: 404 });
		const file = files[pathname === "/" ? "/welcome.html" : pathname] ?? (request.headers.get("Accept")?.includes("text/html") &&
			!/^\/(engines|assets)(\/|$)/.test(pathname) ? files["/index.html"] : undefined);
		if (!file) return new Response(null, { status: 404 });
		const headers = new Headers({
			"Content-Type": file.type,
			"Content-Security-Policy": file.policy.replace("studio.invalid/engines/", origin + "/engines/"),
			"X-Content-Type-Options": "nosniff",
			"Referrer-Policy": "no-referrer",
			"Cache-Control": "public, no-cache",
			ETag: `W/"${file.etag}"`,
			Vary: "Accept, Accept-Encoding",
		});
		if (file === files["/index.html"]) {
			headers.set("Cache-Control", "private, no-store");
			headers.delete("ETag");
			if (request.method === "HEAD") return new Response(null, { headers });
			const { user } = tokenOf(request)
				? await accounts().fetch(origin + "/account/session", { headers: { Cookie: request.headers.get("Cookie")! } }).then(r => r.json<{ user: { id: string } | null }>())
				: { user: null };
			const html = await new Response(stream(file, origin, env)).text();
			return new Response(html.replace('<html lang="en">', `<html lang="en" data-library="${user?.id ?? "guest"}">`), { headers });
		}
		const gzip = file.gzip && /\bgzip\b/.test(request.headers.get("Accept-Encoding") ?? "");
		if (gzip) headers.set("Content-Encoding", "gzip");
		if (request.headers.get("If-None-Match") === headers.get("ETag")) return new Response(null, { headers, status: 304 });
		const body = request.method === "HEAD" ? null : stream(file, origin, env);
		const options = { headers, encodeBody: "manual" as const };
		return new Response(file.gzip && !gzip && body ? body.pipeThrough(new DecompressionStream("gzip")) : body, options);
	},
};

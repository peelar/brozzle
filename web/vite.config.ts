import { defineConfig } from "vite";

const api = process.env.API ?? "http://localhost:8080";

export default defineConfig({
	worker: { format: "es" },
	// The server's CSP has no data: URLs, so nothing may be inlined as one.
	build: { assetsInlineLimit: 0 },
	// The server only takes posts from its own origin.
	server: { proxy: { "/api": { target: api, headers: { origin: api } }, "/engines": api } },
});

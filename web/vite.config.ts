import { defineConfig } from "vite";

const api = process.env.API ?? "http://localhost:8080";

export default defineConfig({
	worker: { format: "es" },
	// The server's CSP has no data: URLs, so nothing may be inlined as one.
	build: {
		assetsInlineLimit: 0,
		rolldownOptions: {
			input: { index: "index.html", portal: "src/portal.ts" },
			output: { entryFileNames: (chunk) => (chunk.name === "portal" ? "portal.js" : "assets/[name]-[hash].js") },
		},
	},
	// The server only takes posts from its own origin.
	server: { proxy: { "/api": { target: api, headers: { origin: api } }, "/engines": api } },
});

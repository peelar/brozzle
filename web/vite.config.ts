import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { zipSync } from "fflate";
import { defineConfig } from "vite";
import desktop from "../desktop/package.json" with { type: "json" };

const api = process.env.API ?? "http://localhost:8080";
const revision = process.env.VITE_REVISION;
const developmentVersion = `v${desktop.version}-dev`;
const version = revision?.startsWith("v") ? revision : revision ? `${developmentVersion}+${revision.slice(0, 7)}` : developmentVersion;

export default defineConfig({
	define: { "import.meta.env.VITE_REVISION": JSON.stringify(version) },
	worker: { format: "es" },
	plugins: [
		{
			name: "build-revision",
			// An open page reads it from the newer page the studio serves, to say which build that is.
			transformIndexHtml: () => [{ tag: "meta", attrs: { name: "revision", content: version }, injectTo: "head" }],
		},
		{
			name: "claude-desktop-extension",
			async generateBundle() {
				const dir = join(import.meta.dirname, "../claude-desktop");
				const source = zipSync({
					"manifest.json": await readFile(join(dir, "manifest.json")),
					"bridge.mjs": await readFile(join(dir, "bridge.mjs")),
				});
				this.emitFile({ type: "asset", fileName: "brozzle.mcpb", source });
			},
		},
		{
			name: "compress-studio-assets",
			// Vite still rewrites imports during generateBundle. Compress the final bytes.
			async writeBundle({ dir }, bundle) {
				for (const name of Object.keys(bundle)) {
					if (!/^assets\/.*\.(js|css|wasm)$/.test(name)) continue;
					const path = join(dir!, name);
					const data = await readFile(path);
					if (data.length < 1024) continue;
					const source = brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } });
					await writeFile(path + ".br", source);
				}
			},
		},
	],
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

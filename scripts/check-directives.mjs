import { globSync, readFileSync } from "node:fs";
import config from "../oxlint.config.ts";

// An inline disable can silence even the plugin that reports it. Check before starting Oxlint.
const exclude = ["**/node_modules/**", ...config.ignorePatterns];
for (const file of globSync("**/*.{js,ts,mjs,cjs,mts,cts,jsx,tsx}", { exclude })) {
	const source = readFileSync(file, "utf8");
	const match = /\/[/*]\s*(?:oxlint|eslint)-disable\b/.exec(source);
	if (match) {
		console.error(`${file}:${source.slice(0, match.index).split("\n").length}: Fix the violation instead of disabling lint checks.`);
		process.exitCode = 1;
	}
}

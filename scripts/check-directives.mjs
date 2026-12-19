import { globSync, readFileSync } from "node:fs";

// An inline disable can silence even the plugin that reports it. Check before starting the linter.
const config = JSON.parse(readFileSync(".oxlintrc.json", "utf8"));
const exclude = ["**/node_modules/**", ...(config.ignorePatterns ?? [])];
for (const file of globSync("**/*.{js,ts,mjs,cjs,mts,cts,jsx,tsx}", { exclude })) {
	const source = readFileSync(file, "utf8");
	const match = /\/[/*]\s*(?:bun-lint|oxlint|eslint)-disable\b/.exec(source);
	if (match) {
		console.error(`${file}:${source.slice(0, match.index).split("\n").length}: Fix the violation instead of disabling lint checks.`);
		process.exitCode = 1;
	}
}

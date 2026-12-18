import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";

// Use Ultracite's safety rules alongside Oxlint correctness, without its formatting conventions.
const safety = [
	"no-async-promise-executor",
	"no-class-assign",
	"no-cond-assign",
	"no-const-assign",
	"no-debugger",
	"no-duplicate-imports",
	"no-eval",
	"no-ex-assign",
	"no-fallthrough",
	"no-func-assign",
	"no-global-assign",
	"no-implied-eval",
	"no-import-assign",
	"no-new-func",
	"no-self-assign",
	"no-throw-literal",
	"no-unreachable",
	"no-unreachable-loop",
	"no-unsafe-finally",
	"no-unsafe-negation",
	"no-unsafe-optional-chaining",
	"typescript/await-thenable",
	"typescript/no-for-in-array",
	"typescript/no-implied-eval",
] as const;

export default defineConfig({
	ignorePatterns: [".amp/**", "**/dist/**", "infra/.web/**", "infra/public/**", "engines/**", "standalone/**", "cad/target/**", "cad/.solidcraft/**"],
	options: { typeAware: true },
	jsPlugins: ["./scripts/oxlint-plugin.mjs"],
	rules: {
		...Object.fromEntries(safety.map((name) => [name, core.rules[name]])),
		"typescript/ban-ts-comment": ["error", { "ts-expect-error": true }],
		"typescript/no-confusing-non-null-assertion": "error",
		"typescript/no-unsafe-declaration-merging": "error",
		"typescript/no-wrapper-object-types": "error",
		"no-script-url": "error",
		eqeqeq: ["error", "always", { null: "ignore" }],
		"typescript/no-floating-promises": "error",
		"typescript/no-misused-promises": ["error", { checksVoidReturn: false }],
		"brozzle/boundaries": "error",
	},
	overrides: [
		{
			files: ["**/*.test.*", "**/*.e2e.*"],
			rules: {
				// Link validation tests pass hostile URL literals to the real validators.
				"no-script-url": "off",
				// Node's test runner awaits registered tests and suites itself.
				"typescript/no-floating-promises": [
					"error",
					{ allowForKnownSafeCalls: [{ from: "package", package: "node", name: ["test", "it", "describe", "suite"] }] },
				],
			},
		},
		{
			files: ["**/*"],
			// Raw printer reports and the heterogeneous MCP registry still have one open type each.
			excludeFiles: ["src/lan.ts", "src/mcp.ts", "test/**", "web/test/**"],
			rules: { "typescript/no-explicit-any": "error" },
		},
		{
			files: ["web/src/**"],
			rules: { "brozzle/effect-ui": "error" },
		},
	],
});

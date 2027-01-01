import { relative, resolve } from "node:path";
import { isBuiltin } from "node:module";

const projectPath = (file) => relative(process.cwd(), file).replaceAll("\\", "/");
const shared = new Set([
	"src/assembly.ts",
	"src/beside.ts",
	"src/bodies.ts",
	"src/capabilities.ts",
	"src/check-slice.ts",
	"src/colors.ts",
	"src/design-name.ts",
	"src/fit-geometry.ts",
	"src/gcode.ts",
	"src/history.ts",
	"src/impact.ts",
	"src/mechanical-checks.ts",
	"src/part-sizes.ts",
	"src/pieces.ts",
	"src/plates.ts",
	"src/portable.ts",
	"src/presets.ts",
	"src/project.ts",
]);

function boundaries(context) {
	const file = projectPath(context.filename);
	const browser = file.startsWith("web/src/") || file.startsWith("web/public/") || shared.has(file);
	function check(node) {
		const source = node.type === "CallExpression" ? node.arguments[0]?.value : node.source?.value;
		if (typeof source !== "string" || node.importKind === "type" || node.exportKind === "type") return;
		if (node.specifiers?.length && node.specifiers.every((s) => s.importKind === "type" || s.exportKind === "type")) return;
		const target = source.startsWith(".") ? projectPath(resolve(context.filename, "..", source.split("?")[0])) : "";
		if (browser && (isBuiltin(source) || (target.startsWith("src/") && !shared.has(target)))) {
			context.report({ node, message: "Keep server code out of the browser. Import types only or use a shared, browser-safe module." });
		}
		if (file.startsWith("src/") && target.startsWith("web/src/")) context.report({ node, message: "Server modules cannot depend on the UI." });
	}
	return {
		ImportDeclaration: check,
		ExportNamedDeclaration: check,
		ExportAllDeclaration: check,
		ImportExpression: check,
		CallExpression(node) {
			if (node.callee.name === "require") check(node);
			if (node.callee.type === "MemberExpression" && property(node.callee) === "only" && /\.(test|e2e)\./.test(file)) {
				context.report({ node, message: "Remove focused tests so the whole suite runs." });
			}
		},
	};
}

const markup = new Set([
	"innerHTML",
	"outerHTML",
	"insertAdjacentHTML",
	"insertAdjacentElement",
	"insertAdjacentText",
	"createElementNS",
	"createTextNode",
	"appendChild",
	"insertBefore",
	"replaceChild",
	"removeChild",
	"prepend",
	"innerText",
]);
const property = (node) => (node.computed ? node.property.value : node.property.name);

// Mount is for browser resources. Effect UI owns the nodes, their text and event dispatch.
function create(context) {
	const file = projectPath(context.filename).slice("web/src/".length);
	const report = (node, message) => context.report({ node, message });
	function checkRuntime(node, name) {
		if (/^run(?:Fork|Promise|Sync|Callback)/.test(name) && !["main.ts", "portal.ts"].includes(file)) {
			report(node, "Start the Effect runtime only at an entry point. Use a command, subscription or mount here.");
		}
	}
	return {
		ImportSpecifier(node) {
			if (node.parent.source.value === "effect/Effect") checkRuntime(node, node.imported.name);
		},
		MemberExpression(node) {
			const key = property(node);
			checkRuntime(node, key);
			if (key === "append" && !["model-view.ts", "insecure.ts"].includes(file) && !(file === "studio.ts" && node.object.name === "form"))
				report(node, "Render children from the component model.");
			if (markup.has(key)) report(node, "Render markup with Effect UI children, not DOM mutations.");
			if (key === "createElement") {
				const tag = node.parent.type === "CallExpression" && node.parent.arguments[0]?.value;
				if (tag === "canvas" && ["model-view.ts", "photo-square.ts"].includes(file)) return;
				if (tag === "textarea" && file === "insecure.ts") return; // Clipboard fallback.
				if (tag === "div" && file === "account-panel.ts") return; // Shadow root host.
				report(node, "Use an Effect UI element. Mount only the external resource it needs.");
			}
			if (key === "replaceChildren" && !["account-panel.ts", "portal-account.ts"].includes(file)) report(node, "Render children from the component model.");
			// Pairing links and one-time keys must never enter model snapshots.
			if (key === "textContent" && !["portal-account.ts", "portal-agents.ts"].includes(file)) report(node, "Render text from the component model.");
		},
		CallExpression(node) {
			if (node.callee.type !== "MemberExpression") return;
			const key = property(node.callee);
			const [arg] = node.arguments;
			if (key === "attr" && /^on[a-z]/i.test(arg?.value)) report(arg, "Use .on(event, message) for typed dispatch.");
			if (key === "attrs" && arg?.type === "ObjectExpression") {
				for (const prop of arg.properties) if (/^on[a-z]/i.test(prop.key?.name ?? prop.key?.value)) report(prop, "Use .on(event, message) for typed dispatch.");
			}
		},
	};
}

export default { meta: { name: "brozzle" }, rules: { "effect-ui": { create }, boundaries: { create: boundaries } } };

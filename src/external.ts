// Streamable HTTP MCP. Each request stands alone. Only saved versions and the print queue survive a call.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { compile } from "@earendil-works/pi-schema";
import type { Harness, ToolExecutionApi } from "@earendil-works/pi-durable";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { context, printerTools } from "./agent.ts";
import { hasPrinter } from "./backend.ts";
import { command, inspect, run } from "./cad.ts";
import type { createChats } from "./chats.ts";
import { DESIGNS, listDesigns, listDesignsTool, oneAtATime, withCad, writeVersion } from "./designs.ts";
import { lanTools } from "./lan-tools.ts";
import { addFile } from "./library.ts";
import { text, type Output } from "./mcp.ts";
import { PrintsDoc } from "./print-job.ts";

const designId = { type: "string", pattern: "^[a-z0-9][a-z0-9-]*$" };
const positiveId = { type: "integer", minimum: 1 };
const build: Tool = {
	name: "build_design",
	description: "Build and save a printable SolidCraft version in mm. Start empty or edit a design_id at its latest version. Use find_commands for parameters. Command groups: solid, sketch, parameters, construction, surface, modify, pattern. Example steps: [{\"id\":\"solid.box\",\"params\":{\"length\":20,\"width\":20,\"height\":5}}]. Returns dimensions, preview and download links.",
	inputSchema: {
		type: "object", additionalProperties: false, required: ["name", "note", "steps"],
		properties: {
			name: { type: "string", minLength: 1, maxLength: 80 }, note: { type: "string", maxLength: 200 },
			kind: { enum: ["one-off", "product"] }, design_id: designId, version: positiveId,
			steps: { type: "array", minItems: 1, maxItems: 150, items: {
				type: "object", additionalProperties: false, required: ["id", "params"],
				properties: {
					id: { type: "string", pattern: "^(solid|sketch|parameters|construction|surface|modify|pattern)\\.[a-z0-9_]+$" },
					params: { type: "object" },
				},
			} },
		},
	},
};

type Build = { name: string; note: string; kind?: "one-off" | "product"; design_id?: string; version?: number; steps: { id: string; params: object }[] };

async function saved(id: string, number?: number) {
	const design = (await listDesigns()).find((item) => item.id === id);
	const found = design?.versions.find((item) => number === undefined || item.number === number);
	if (!design || !found) throw new Error("No such design version. Check list_designs.");
	return { design, found, folder: join(DESIGNS, id, `v${found.number}`) };
}

async function make({ name, note, kind, design_id: id, version, steps }: Build, origin: string): Promise<Output> {
	if (!!id !== (version !== undefined)) throw new Error("Supply design_id and version together when editing.");
	return withCad(async (client) => {
		const base = id ? await saved(id, version) : undefined;
		if (base) await run(client, "open", { path: join(base.folder, "model.sc") });
		else await run(client, "new_design", { name });
		for (const step of steps) await command(client, step.id, step.params);
		const { problems, parameters } = await inspect(client);
		if (problems.length) throw new Error(problems.join("\n"));
		const result = await oneAtATime(async () => {
			if (id && (await saved(id)).found.number !== version) throw new Error("A newer version exists. Check list_designs.");
			return writeVersion(client, { design: id ?? null, name, note, kind: kind ?? base?.design.kind ?? "one-off" });
		});
		const url = `${origin}/api/designs/${result.design}/v${result.version}`;
		const output = text({ design_id: result.design, version: result.version, size_mm: result.size, parameters,
			library_file_id: result.libraryFileId, stl: url + "/model.stl", source: url + "/model.sc" });
		output.output.push({ type: "image", mimeType: "image/png", data: await readFile(join(DESIGNS, result.design, `v${result.version}`, "iso.png"), "base64") });
		return output;
	});
}

const inspectVersion: Tool = {
	name: "inspect_design", description: "Read a saved version's bodies, dimensions, features and parameters before editing. Defaults to the latest version.",
	inputSchema: { type: "object", additionalProperties: false, required: ["design_id"], properties: { design_id: designId, version: positiveId } },
};
const find: Tool = {
	name: "find_commands", description: "Find SolidCraft modeling commands and their parameters for build_design.",
	inputSchema: { type: "object", additionalProperties: false, required: ["query"], properties: { query: { type: "string" } } },
};
const status: Tool = {
	name: "print_status", description: "Approval, progress and outcome of the studio's most recent print requests.",
	inputSchema: { type: "object", additionalProperties: false, properties: {} },
};

// Only tools that need the call id, conversation id or a transaction. No agent, arbitrary MCP forwarding or printer controls.
const allowed = new Set(["design_file", "find_presets", "slice_model", "get_printer_status", "list_files", "queue_overview", "add_to_queue", "request_print"]);

export async function serveMcp(request: IncomingMessage, response: ServerResponse, origin: string, chats: ReturnType<typeof createChats>, harness: Harness) {
	const offline = !hasPrinter();
	const tools = [listDesignsTool, ...(offline ? lanTools : printerTools()).filter(({ name }) => allowed.has(name) &&
		(!offline || ["design_file", "find_presets", "slice_model", "list_files"].includes(name)))];
	const catalog: Tool[] = [build, find, inspectVersion, status, ...tools.map(({ name, description, parameters }) => ({
		name, description: name === "request_print" ? "Ask for human approval in the studio. Give the user the link. Check print_status later." : description,
		inputSchema: name === "request_print" ? { type: "object" as const, properties: { queue_item_id: positiveId }, additionalProperties: false, required: ["queue_item_id"] }
			: parameters as Tool["inputSchema"],
	}))];
	async function call(name: string, args: Record<string, unknown>): Promise<Output> {
		const spec = catalog.find((item) => item.name === name);
		if (!spec) throw new Error("Unknown or unavailable tool");
		const schema = compile(spec.inputSchema);
		if (!schema.check(args)) throw new Error(JSON.stringify(schema.errors(args)));
		if (name === find.name) return withCad((client) => run(client, "find_commands", { query: args.query, detail: true }));
		if (name === inspectVersion.name) {
			const { folder } = await saved(String(args.design_id), args.version as number | undefined);
			return withCad(async (client) => {
				await run(client, "open", { path: join(folder, "model.sc") });
				return run(client, "inspect_design", {});
			});
		}
		if (name === build.name) return make(args as Build, origin);
		if (name === status.name) {
			const prints = (await harness.snapshot(PrintsDoc, context))!.prints;
			return text(Object.values(prints).slice(-30).reverse());
		}
		if (offline && name === "design_file") {
			const { folder, found } = await saved(String(args.design_id), args.version as number | undefined);
			const file = addFile(`${args.design_id}-v${found.number}.stl`, await readFile(join(folder, "model.stl")));
			return text({ library_file_id: file.id, version: found.number, size_mm: found.size });
		}
		const tool = tools.find((item) => item.name === name)!;
		// Only slices and approval cards need a place in the studio. No message is sent to its model.
		const owner = name === "slice_model" || name === "request_print" ? await chats.start("mcp", "MCP prints", true) : undefined;
		const api = { conversationId: owner?.id, callId: randomUUID(), commit: owner?.commit.bind(owner) } as ToolExecutionApi;
		const result = await tool.execute(args, api, context) as Output;
		if (name === "slice_model" && !result.isError && result.output[0]?.type === "text") {
			const slice = JSON.parse(result.output[0].text);
			return text({ ...slice, gcode: `${origin}/api/gcode/${slice.library_file_id}` });
		}
		if (name === "request_print" && !result.isError) {
			const prints = (await harness.snapshot(PrintsDoc, context))!.prints;
			const card = Object.values(prints).find((p) => p.queueItemId === args.queue_item_id && p.status !== "done");
			if (card) result.output.push({ type: "text", text: `${origin}/chats/${card.chat}` });
		}
		return result;
	}

	const server = new Server({ name: "brozzle", version: "1.0.0" }, { capabilities: { tools: {} },
		instructions: "Use list_designs, find_commands and build_design. Get a saved STL's id with design_file, check printer and filament presets, then slice_model. Without a printer specify a printer profile. Only queue when asked. After add_to_queue use request_print and give the human the link. Never approve a print." });
	server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: catalog }));
	server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
		try {
			const result = await call(params.name, params.arguments ?? {});
			return { content: result.output, isError: result.isError ?? false };
		} catch (error) {
			return { content: [{ type: "text", text: error instanceof Error ? error.message : "Tool failed" }], isError: true };
		}
	});
	const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
	response.once("close", () => void server.close());
	await server.connect(transport);
	await transport.handleRequest(request, response);
}

import { AsyncLocalStorage } from "node:async_hooks";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { type ConversationId, defineTool } from "@earendil-works/pi-durable";
import { Refused } from "./portable.ts";

export type Tool = ReturnType<typeof defineTool<any>>;
export type Output = { output: (TextContent | ImageContent)[]; isError: boolean };

// Programs need intact JSON for topology and inspection. Keep the smaller text budget for chat.
export const programOutput = new AsyncLocalStorage<boolean>();

export function unpack(result: Output, images: Output["output"]) {
	const parts = result.output
		.filter((p) => p.type === "text")
		.map((p) => p.text)
		.join("\n");
	if (result.isError) throw new Refused(parts);
	for (const item of result.output) if (item.type === "image" && images.length < 6) images.push(item);
	try {
		return JSON.parse(parts);
	} catch {
		return parts || { image: images.length };
	}
}

export const text = (value: unknown, isError = false): Output => ({
	output: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
	isError,
});

export async function callMcp(client: Client, name: string, args: unknown, signal?: AbortSignal): Promise<Output> {
	const result = await client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
		timeout: 10 * 60_000,
		...(signal ? { signal } : {}),
	});
	const MAX_TEXT = programOutput.getStore() ? 1_000_000 : 30_000;
	const output = (result.content as (TextContent | ImageContent)[]).map((part) =>
		part.type === "text" && part.text.length > MAX_TEXT ? { ...part, text: `${part.text.slice(0, MAX_TEXT)}\n[Cut at ${MAX_TEXT} characters]` } : part,
	);
	return { output, isError: result.isError === true };
}

/** The named tools of an MCP server as agent tools. Fails when the server stopped offering one. */
export async function mcpTools(
	client: Client,
	names: readonly string[],
	call: (name: string, args: unknown, signal: AbortSignal | undefined, conversation: ConversationId) => Promise<Output> = (name, args, signal) =>
		callMcp(client, name, args, signal),
): Promise<Tool[]> {
	const { tools } = await client.listTools();
	return names.map((name) => {
		const tool = tools.find((offered) => offered.name === name);
		if (!tool) throw new Error(`The MCP server no longer offers ${name}`);
		return defineTool({
			name,
			description: tool.description ?? name,
			parameters: tool.inputSchema as never,
			replay: tool.annotations?.readOnlyHint ? "safe" : "unsafe",
			execute: (args, { conversationId }, { abortSignal }) => call(name, args, abortSignal, conversationId),
		});
	});
}

import { withAbortSignal } from "@earendil-works/chord/context";
import { defineTool, type EntryRecord } from "@earendil-works/pi-durable";
import { compile, obj, str } from "@earendil-works/pi-schema";
import type { Visual } from "./api.ts";
import { CHAT_PROGRAM_MS, execute } from "./execute.ts";
import { text, unpack, type Output, type Tool } from "./mcp.ts";

// Never derive cards from the program's return value: it can omit a real save or invent one.
type StudioCard = { id: string; name: string; text: string; visual?: Visual };
export function programCards(entry: EntryRecord): StudioCard[] {
	const message = entry.model?.[0];
	return message?.role === "toolResult" && message.toolName === "execute" ? ((message.details as { cards?: StudioCard[] } | undefined)?.cards ?? []) : [];
}

/** Where in an answer the plain pictures are that only the agent looks at. The person sees the drawn one instead. */
export function agentPictures(entry: EntryRecord): number[] {
	const message = entry.model?.[0];
	return message?.role === "toolResult" && message.toolName === "execute" ? ((message.details as { unseen?: number[] } | undefined)?.unseen ?? []) : [];
}

/** Only non-interactive methods go here. The caller supplies the same allowlist for discovery and execution. */
export function programTools(methods: Tool[]) {
	const catalog = new Map(methods.map((method) => ["studio." + method.name, method]));
	const names = [...catalog.keys()];
	return [
		defineTool({
			name: "search",
			description: "Find studio methods by keyword or name. Use api for the index or separate several names with spaces for their argument schemas.",
			parameters: obj({ query: str({ minLength: 1, maxLength: 200 }) }),
			replay: "safe",
			execute: async ({ query }) => {
				const words = query
					.toLowerCase()
					.trim()
					.split(/[\s,]+/);
				const matches = names.filter((name) => words.some((word) => name.includes(word)));
				if (!matches.length || words.includes("api")) return text(names);
				return text(
					matches.map((name) => {
						const { description, parameters } = catalog.get(name)!;
						return { name, description, parameters };
					}),
				);
			},
		}),
		defineTool({
			name: "execute",
			description:
				"Run sandboxed JavaScript over the methods from search. Await one operation at a time with one options object. Return JSON, e.g. return await studio.list_designs({}). Images and cards appear automatically. No network or filesystem. Earlier writes persist on error: inspect before retrying. Limit: 150 calls or ten minutes.",
			parameters: obj({ code: str({ minLength: 1, maxLength: 100000 }) }),
			executionMode: "sequential",
			replay: "unsafe",
			execute: async ({ code }, tool, context) => {
				const images: Output["output"] = [];
				const cards: StudioCard[] = [];
				const unseen: number[] = [];
				let sequence = 0;
				const dispatch = async (name: string, args: unknown[], signal: AbortSignal) => {
					signal.throwIfAborted();
					const method = catalog.get(name)!;
					const schema = compile(method.parameters);
					const input = args.length ? args[0] : {};
					if (args.length > 1 || !schema.check(input)) throw new Error(`${name} takes one object: ${JSON.stringify(schema.errors(input))}`);
					const id = `${tool.callId}-${++sequence}`;
					const api = Object.create(tool, { callId: { value: id } });
					const result = (await method.execute(input, api, withAbortSignal(signal, context))) as Output & {
						details?: { visual?: Visual };
					};
					const before = images.length;
					const value = unpack(result, images);
					const visual = result.details?.visual;
					// The program's own answer comes before the pictures.
					if (visual?.kind === "scene" && images.length > before) unseen.push(before + 1);
					if (visual) cards.push({ id, name: method.name, visual, text: "" });
					else if (method.name === "read_thread" || (["slice_model", "prepare_print"].includes(method.name) && value.library_file_id)) {
						const { thread_id, title, name, design, print_time_minutes, filament_grams } = value;
						cards.push({
							id,
							name: method.name === "prepare_print" ? "slice_model" : method.name,
							text: JSON.stringify({ thread_id, title, name, design, print_time_minutes, filament_grams }),
						});
					}
					return value;
				};
				const chat = String(tool.conversationId);
				try {
					const value = await execute(
						`chat:${chat}`,
						chat,
						String(tool.taskId),
						code,
						names,
						dispatch,
						context.abortSignal ?? new AbortController().signal,
						CHAT_PROGRAM_MS,
					);
					return { output: [...text(value).output, ...images], isError: false, details: { cards, unseen } };
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					return { ...text(message.replace(/^Error: (.*)\n\s+at <program>:\d+:\d+$/, "$1"), true), details: { cards, unseen: [] } };
				}
			},
		}),
	];
}

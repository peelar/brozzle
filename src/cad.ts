import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { Parameter } from "./api.ts";
import { callMcp, type Output } from "./mcp.ts";
import { Refused } from "./portable.ts";

/** When memory runs out, Linux ends the program without a word. */
const STOPPED =
	"The CAD program stopped before it finished. The computer the studio runs on may be short of memory. Saved versions are safe. It starts again with the next call.";

/** Starts the program with one empty design. It can open and write only files in these folders. */
export async function openCad(folders: string[], onClose?: () => void): Promise<Client> {
	const client = new Client({ name: "print-agent", version: "1.0.0" });
	if (onClose) client.onclose = onClose;
	// The transport passes on only harmless variables such as PATH, so no key reaches the CAD program.
	await client.connect(
		new StdioClientTransport({
			command: process.env.SOLIDCRAFT ?? "solidcraft-cli",
			args: ["mcp", "--headless", ...folders.flatMap((path) => ["--allow-path", path])],
		}),
	);
	const call = client.callTool.bind(client);
	client.callTool = (...args) =>
		call(...args).catch((error: unknown) => {
			throw error instanceof McpError && error.code === ErrorCode.ConnectionClosed ? new Error(STOPPED) : error;
		});
	return client;
}

export async function run(client: Client, name: string, args: unknown): Promise<Output> {
	const result = await callMcp(client, name, args);
	if (result.isError) throw new Error(`${name}: ${JSON.stringify(result.output)}`);
	return result;
}

/** Runs a command of SolidCraft itself. A refusal is worded for people. */
export async function command(client: Client, id: string, params: object): Promise<void> {
	const { output, isError } = await callMcp(client, "call_command", { id, params });
	const [first] = output;
	if (isError) throw new Refused(first?.type === "text" ? first.text : `${id} failed`);
}

export async function read<T>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
	const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 10 * 60_000 });
	const [first] = result.content as { text?: string }[];
	if (result.isError) throw new Error(`${name}: ${first?.text}`);
	return JSON.parse(first!.text!) as T;
}

/** Read the full analysis, even for models with more faces than fit in a chat tool result. */
export function analysis<T>(client: Client, id: string, params: object): Promise<T> {
	return read<T>(client, "call_command", { id, params });
}

type Body = { name: string; closed: boolean; bbox: { min: number[]; max: number[] }; volume_mm3: number; area_mm2: number; center_of_mass: number[] };
type Inspected = {
	name: string;
	bodies: Body[];
	params: { name: string; expression: string; value: number | null; unit: string; model: boolean; comment: string; error: string | null }[];
	timeline?: { id?: number; name?: string; type?: string; suppressed?: boolean; rolled_back?: boolean; error?: string | null }[];
	marker?: number;
	undo: number;
	redo: number;
};

export async function inspect(client: Client) {
	const { name, bodies, params, timeline, marker, undo, redo } = await read<Inspected>(client, "inspect_design");
	const features = (timeline ?? []).map(({ id }) => id);
	return {
		name,
		undo,
		redo,
		bodies: bodies.length,
		parameters: params.flatMap(({ model, name, expression, value, unit, comment, error }): Parameter[] =>
			model ? [] : [{ name, expression, value, unit, comment, ...(error ? { error } : {}) }],
		),
		problems: (timeline ?? []).flatMap((step) => (step.error ? [`${step.name}: ${step.error}`] : [])),
		snapIds: (timeline ?? []).flatMap(({ id, type, suppressed, rolled_back }) =>
			id !== undefined && type === "SnapFitFeature" && !suppressed && !rolled_back ? [id] : [],
		),
		/** The steps of the history, when all of them are built. */
		features: marker === features.length ? features : undefined,
	};
}

/** Every body with its box in mm. */
export const measureBodies = async (client: Client) => (await read<{ bodies: Body[] }>(client, "measure")).bodies;

/** The bounding box in mm. Throws when the design can't be printed. */
export async function measurePrintable(client: Client): Promise<[number, number, number]> {
	const bodies = await measureBodies(client);
	if (!bodies.length) throw new Refused("The design has no bodies");
	const open = bodies.filter(({ closed }) => !closed).map((body) => body.name);
	if (open.length) throw new Refused(`These bodies are not closed solids and cannot be printed: ${open.join(", ")}`);
	return [0, 1, 2].map((axis) => Math.max(...bodies.map(({ bbox }) => bbox.max[axis]!)) - Math.min(...bodies.map(({ bbox }) => bbox.min[axis]!))) as [
		number,
		number,
		number,
	];
}

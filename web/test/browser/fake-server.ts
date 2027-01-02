// The built web app with a made-up server behind it, so that the browser tests need no model or printer.
import { createServer, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Readable } from "node:stream";
import type {
	AgentChange,
	AgentChoices,
	AgentPick,
	Effort,
	Account,
	Board,
	Chat,
	ChatEntry,
	MessageReference,
	ChatUpdate,
	Connection,
	Deleted,
	Design,
	DesignVersion,
	Draft,
	Events,
	Parameter,
	Print,
	PrintCode,
	Placement,
	Project,
	RaceView,
	RebuildRequest,
	SaveRequest,
	Slice,
} from "../../../src/api.ts";
import { modelRecommendation } from "../../../src/model-recommendations.ts";
import { EFFORTS } from "../../../src/portable.ts";
import { goneTo } from "../../../src/history.ts";
import { serveWeb } from "../../../src/web.ts";
import { analyse } from "../../../src/remix-geometry.ts";

type Talk = Omit<ChatUpdate, "entries" | "failure" | "modeling"> & {
	id: string;
	title: string;
	at: number;
	archived?: boolean;
	agent?: AgentPick;
	startedBy: string | undefined;
	entries: ChatEntry[];
	open: Draft | null;
	failure: string | undefined;
	modeling: boolean;
	timers: NodeJS.Timeout[];
};
type State = {
	startProblem?: PrintCode;
	holdSlice?: boolean;
	finishSlice?: () => void;
	chats: Talk[];
	designs: Design[];
	board: Board;
	prints: Record<string, Print>;
	slices: Slice[];
	races: RaceView[];
	projects: Project[];
	/** With what comes back when it is restored. */
	deleted: (Deleted & { projects: Project[]; gone: Design[] })[];
	account: Account;
	connection: Connection;
	claude: { count: number; link?: string; here?: boolean; ended?: boolean; percent?: number };
	agents: AgentChoices;
};

const supports = { fallback: true, watching: true, webSearch: true };
/** A ChatGPT plan's models with the efforts pi-ai gives them, and the studio's own defaults. */
function planModels(recommendations = true, bothProviders = false): AgentChoices {
	const from = (lowest: Effort) => EFFORTS.filter((effort) => effort !== "minimal" && EFFORTS.indexOf(effort) >= EFFORTS.indexOf(lowest));
	const models = [
		["gpt-5.6-luna", "GPT-5.6 Luna", "off"],
		["gpt-5.6-sol", "GPT-5.6 Sol", "off"],
		["gpt-5.6-terra", "GPT-5.6 Terra", "off"],
		["gpt-6-astra", "GPT-6 Astra", "low"],
		["gpt-6-luna", "GPT-6 Luna", "off"],
		["gpt-6-sol", "GPT-6 Sol", "off"],
		["gpt-6.1-sol", "GPT-6.1 Sol", "low"],
		["gpt-6.1-terra", "GPT-6.1 Terra", "off"],
		["gpt-6.2-astra", "GPT-6.2 Astra", "low"],
		["gpt-6.2-sol", "GPT-6.2 Sol", "low"],
		["gpt-6.3-astra", "GPT-6.3 Astra", "low"],
	]
		.map(([id, name, lowest]) => ({
			provider: "chatgpt",
			providerName: "ChatGPT",
			id: id!,
			name: name!,
			efforts: from(lowest as Effort),
		}))
		.toReversed();
	const builtIn = { provider: "chatgpt", model: "gpt-6.3-astra", effort: "medium" as Effort };
	const providers = [{ id: "chatgpt", name: "ChatGPT", supports }];
	if (bothProviders) {
		const duplicate = models.find(({ id }) => id === "gpt-6-luna")!;
		providers.push({ id: "openai-api", name: "OpenAI API", supports });
		models.push({ ...duplicate, provider: "openai-api", providerName: "OpenAI API" });
	}
	const api = new URL("https://api.openai.com/v1");
	return {
		models: models.map((model) => {
			const recommendation = recommendations && modelRecommendation(model.provider === "chatgpt" ? "chatgpt" : api, model.id);
			return recommendation ? { ...model, recommendation } : model;
		}),
		providers,
		fallback: null,
		chat: builtIn,
		builtIn,
	};
}
function claudeModels(withChatGPT: boolean): AgentChoices {
	const chat = { provider: "claude-code", model: "sonnet", effort: "medium" as Effort };
	const choices: AgentChoices = withChatGPT ? planModels() : { models: [], providers: [], chat, fallback: null, builtIn: chat };
	choices.providers.push({ id: "claude-code", name: "Claude Code", supports: { fallback: false, watching: false, webSearch: false } });
	for (const [id, name] of [
		["fable", "Fable 5.2"],
		["opus", "Opus 5.6"],
		["sonnet", "Sonnet 5.6"],
		["haiku", "Haiku 5.5"],
	] as const) {
		const recommendation = modelRecommendation("claude-code", id);
		choices.models.push({
			provider: "claude-code",
			providerName: "Claude Code",
			id,
			name,
			efforts: id === "haiku" ? ["off"] : ["low", "medium", "high"],
			...(recommendation && { recommendation }),
		});
	}
	return choices;
}
/** An API key for a provider that offers one model, which doesn't reason. */
function tokenModel(): AgentChoices {
	const only = { provider: "openai-api", model: "gpt-4.1", effort: "off" as Effort };
	return {
		models: [{ provider: "openai-api", providerName: "OpenAI API", id: "gpt-4.1", name: "GPT-4.1", efforts: ["off"] }],
		providers: [{ id: "openai-api", name: "OpenAI API", supports }],
		chat: only,
		fallback: null,
		builtIn: only,
	};
}
/** Sets or clears what `change` names, "" clearing it. */
function changePick(pick: AgentPick, { provider, model, effort }: AgentChange): AgentPick {
	const next = { ...pick };
	if (provider === "") delete next.provider;
	else if (provider) next.provider = provider;
	if (model === "") delete next.model;
	else if (model) next.model = model;
	if (effort === "") delete next.effort;
	else if (effort) next.effort = effort;
	return next;
}

function defaultAccount(chatgptConnected = true, apiConnected = false): Account {
	return {
		signedIn: chatgptConnected || apiConnected,
		providers: [
			{ id: "chatgpt", name: "ChatGPT", auth: "oauth", connected: chatgptConnected },
			{ id: "openai-api", name: "OpenAI API", auth: "api-key", connected: apiConnected, api: { baseUrl: "https://api.openai.com/v1", modelId: "gpt-4.1" } },
		],
	};
}

/** Stands in for the CAD program: a box as wide as the parameter `span`. */
function box([x, y, z]: readonly number[], [ox, oy, oz] = [0, 0, 0]): Buffer {
	const corner = (n: number) => [ox + (n & 1 ? x! : 0), oy + (n & 2 ? y! : 0), oz + (n & 4 ? z! : 0)];
	const faces = [
		[0, 2, 3, 1],
		[4, 5, 7, 6],
		[0, 1, 5, 4],
		[2, 6, 7, 3],
		[0, 4, 6, 2],
		[1, 3, 7, 5],
	];
	const triangles = faces.flatMap(([a, b, c, d]) => [
		[a!, b!, c!],
		[a!, c!, d!],
	]);
	const stl = Buffer.alloc(84 + triangles.length * 50);
	stl.writeUInt32LE(triangles.length, 80);
	triangles.forEach((triangle, index) => triangle.flatMap(corner).forEach((value, n) => stl.writeFloatLE(value, 84 + index * 50 + 12 + n * 4)));
	return stl;
}
const parameter = (name: string, expression: string): Parameter => ({ name, expression, value: parseFloat(expression), unit: "mm", comment: "" });
const width = (parameters: readonly Parameter[]) => parameters.find(({ name }) => name === "span")?.value ?? 30;
const plate = () =>
	readFile(join(import.meta.dirname, "../../verify/fixtures/plate.json"), "utf8").then(
		(text) => JSON.parse(text) as { params: { name: string; expr: string }[] },
	);
const layers = () =>
	Array.from({ length: 20 }, (_, n) => {
		const edge = 10 - n / 4;
		const square = [
			[edge, edge],
			[-edge, edge],
			[-edge, -edge],
			[edge, -edge],
		]
			.map(([x, y]) => `G1 X${128 + x!} Y${128 + y!} E1`)
			.join("\n");
		return `; CHANGE_LAYER\n; Z_HEIGHT: ${((n + 1) * 0.2).toFixed(1)}\nG1 X${128 + edge} Y${128 - edge} F9000\n; FEATURE: Outer wall\n${square}\n; FEATURE: Sparse infill\nG1 X${128 - edge} Y${128 + edge} E1`;
	}).join("\n");

type Client = { response: ServerResponse; chat: string | null; sent: Set<string> };

let n = 100;
const id = () => `e${n++}`;
const A = "api/pictures/a",
	B = "api/pictures/b";
const facts = {
	file: "headphone-hook-v3.gcode.3mf",
	printer: "P1S",
	minutes: 134,
	grams: 38.4,
	filament: "PLA Basic, Jade White",
	layer: "0.2 mm",
	plate: "Textured PEI",
	ignoresFilamentCheck: true,
};
let s: State;
const clients = new Set<Client>();
let log: string[] = [];
export let attachments: File[] = [];
let fails: Record<string, boolean> = {};
let timers: NodeJS.Timeout[] = [];
/** Answers like a static host, with the page alone. */
let isAlone = false;
/** What the next look at the printer finds. */
let found: Connection | undefined;
/** The sources of versions saved from the page. */
const saved = new Map<string, object>();
const history = (): ChatEntry[] => [
	{
		id: "h1",
		type: "user",
		text: "I want a hook for my headphones that slides over the edge of a 25 mm desk. No screws.",
		files: ["desk-edge.jpg"],
		pictures: [A],
	},
	{
		id: "h2",
		type: "assistant",
		parts: [
			{ type: "text", text: "A clamp-on hook, then. I'll model it with 0.3 mm clearance so it slides on snug." },
			{
				type: "call",
				id: "c1",
				name: "save_version",
				args: { design_id: "headphone-hook", name: "Headphone hook", kind: "one-off", note: "Thicker lip and rounded edges where the headband sits." },
			},
		],
	},
	{
		id: "h3",
		type: "result",
		callId: "c1",
		text: JSON.stringify({ design_id: "headphone-hook", version: 3, library_file_id: 81, size_mm: [62, 40, 48] }),
		isError: false,
		pictures: [B, A],
		saved: { design: "headphone-hook", version: 3, size: [62, 40, 48] },
	},
	{
		id: "h4",
		type: "assistant",
		parts: [
			{
				type: "text",
				text: 'Version 3 is ready. What changed:\n\n- The lip is **4 mm** thick instead of 3\n- Edges that touch the headband are rounded to `R6`\n- It prints on its side, so *no supports*\n\n| Setting | Value |\n| --- | --- |\n| Layer | 0.2 mm |\n| Walls | 4 |\n| Infill | 25 % gyroid |\n\nSee [its side](/api/designs/headphone-hook/v3/side.png) or [the design](/designs/headphone-hook?v=3). More about [PLA creep](https://example.com/creep). ![external](https://example.com/x.png) <script>alert(1)</script> <img src=x onerror=alert(1)> [bad](javascript:alert(1))\n\n```python\nhook = cq.Workplane("XY").box(62, 40, 4).edges("|Z").fillet(6).translate((0, 0, desk_thickness / 2))\n```',
			},
		],
	},
	{ id: "h5", type: "event", text: "Cable clip finished printing.", job: "40" },
	{ id: "h6", type: "topic" },
	{ id: "h7", type: "user", text: "Slice it for PLA and queue it.", files: [], pictures: [] },
	{
		id: "h8",
		type: "assistant",
		parts: [
			{ type: "call", id: "c2", name: "slice_model", args: { file_id: 81, mode: "standard", filament_presets: ["PLA Basic"] } },
			{ type: "call", id: "c3", name: "slice_model", args: { file_id: 81, mode: "standard", filament_presets: ["Bambu PLA Basic @BBL P1S 0.4 nozzle"] } },
		],
	},
	{ id: "h9", type: "result", callId: "c2", text: 'No filament preset named "PLA Basic". Use find_presets first.', isError: true, pictures: [] },
	{
		id: "h10",
		type: "result",
		callId: "c3",
		text: JSON.stringify({
			library_file_id: 82,
			name: facts.file,
			design: { design_id: "headphone-hook", version: 3 },
			print_time_minutes: 134,
			filament_grams: 38.4,
			process_preset: "0.20mm Standard @BBL X1C",
			settings: { enable_support: false },
			build_plate: "Textured PEI Plate",
		}),
		isError: false,
		pictures: [],
	},
	{
		id: "h11",
		type: "assistant",
		parts: [
			{ type: "text", text: "Sliced: 2 h 14 min, 38 g. The loaded spool reports 31 g left, and you said to print anyway, so the filament check is off." },
		],
	},
];
const day = 864e5,
	at = (d: number) => new Date(Date.now() - d * day).toISOString();
const version = (number: number, note: string, d: number, size: DesignVersion["size"], pictures: string[], slug: string): DesignVersion => ({
	number,
	note,
	createdAt: at(d),
	size,
	pictures,
	stl: `api/designs/${slug}/${number}/model.stl`,
	source: `api/designs/${slug}/${number}/model.json`,
	libraryFileId: 60 + number,
});
const hookChecks = {
	engine: "SolidCraft",
	checks: [
		{ kind: "dimensions", status: "pass", detail: "The opening matches the desk thickness." },
		{ kind: "thickness", status: "warning", detail: "The wall at the lip is thinner than 1.2 mm.", point: [10, 0, 2] },
		{ kind: "overhang", status: "unknown", detail: "Print orientation has not been checked." },
	],
} satisfies NonNullable<DesignVersion["verification"]>;
const designs = (): Design[] => [
	{
		id: "headphone-hook",
		name: "Headphone hook",
		kind: "one-off",
		versions: [
			{
				...version(3, "Thicker lip and rounded edges where the headband sits.", 0.1, [62, 40, 48], [B, A, B, A, B], "hh"),
				chat: "7",
				verification: hookChecks,
				parameters: [
					{ name: "deskGap", value: 25.3 },
					{ name: "lip", value: 4 },
				],
			},
			{ ...version(2, "Wider opening for the 25 mm desk, 0.3 mm clearance.", 0.5, [62, 40, 44], [A, B], "hh"), chat: "7", verification: hookChecks },
			version(1, "First shape.", 1, [60, 38, 40], [B], "hh"),
		],
	},
	{
		id: "spool-dryer-foot",
		name: "Spool dryer foot with a rather long name",
		kind: "ongoing",
		versions: [version(2, "Grip ribs under the foot.", 2, [80.5, 80.5, 12], [A, B, A], "sd"), version(1, "First shape.", 3, [80, 80, 10], [B], "sd")],
	},
	{ id: "cable-clip", name: "Cable clip", kind: "one-off", versions: [version(1, "First shape.", 5, [18, 12, 9], [B, A], "cc")] },
	{
		id: "cable-box",
		name: "Cable box",
		kind: "one-off",
		versions: [
			{
				...version(1, "Box, lid and knob.", 4, [130, 40, 20], [A, B], "cb"),
				plates: ["Box", "Lid", "Knob"].map((name, index) => ({
					number: index + 1,
					name,
					area: [index * 307.2, 0, index * 307.2 + 256, 256],
					size: [60 - index * 10, 40, 20 - index * 5],
					picture: index ? A : B,
					stl: `api/designs/cb/1/plate-${index + 1}.stl`,
				})),
			},
		],
		instructions: [
			{
				id: "c".repeat(32),
				design: "cable-box",
				version: 1,
				title: "Cable box",
				createdAt: at(4),
				// The board is a part of the Desk lamp project, which the box is a piece of. The screws are in no project.
				needs: [
					{ name: "ESP32-C3 board", quantity: 1 },
					{ name: "M3 screw", quantity: 2 },
					{ name: "Screwdriver", quantity: 1, tool: true },
				],
				parts: [{ name: "Box" }, { name: "ESP32-C3 board", need: 0 }, { name: "Lid" }, { name: "Knob" }],
				steps: [
					{ title: "Set down the box", text: "Open side up, the cable slot facing you.", parts: [0] },
					{
						title: "Screw in the board",
						text: "Port towards the slot. Two screws hold it.",
						parts: [1],
						uses: [
							{ need: 0, count: 1 },
							{ need: 1, count: 2 },
							{ need: 2, count: 1 },
						],
						from: "top",
						distance: 30,
					},
					{ title: "Put on the lid", text: "Lip down. Press until it clicks on both long sides.", parts: [2], from: "top", distance: 20 },
					{
						title: "Push in the knob",
						text: "Square peg into the square hole in the middle of the lid.",
						parts: [3],
						from: "top",
						distance: 15,
						warning: "Knob runs into Lid on the way in from the top, 4 mm out. Check the side and the order.",
					},
				],
			},
		],
	},
	// Opened from an STL file, so a plain shape without dimensions.
	{ id: "drill-guide", name: "Drill guide", kind: "one-off", versions: [version(1, "From drill-guide.stl.", 11, [30, 20, 4], [A], "dg")] },
	{
		id: "shelf-bracket",
		name: "Shelf bracket",
		kind: "ongoing",
		versions: [version(4, "Second screw hole.", 8, [90, 60, 45], [A, B], "sb"), version(1, "First shape.", 12, [90, 60, 40], [B], "sb")],
	},
];
const board = (): Board => ({
	planned: [
		{
			id: "queue-21",
			fileId: 82,
			sliced: { mode: "standard", filament: "Bambu PLA Basic @BBL P1S", profile: "Bambu Lab P1S 0.4 nozzle" },
			title: "Headphone hook",
			printer: "P1S",
			state: "held",
			note: "Waiting for your approval",
			minutes: 134,
			grams: 38.4,
			filament: "PLA Basic",
			progress: null,
			picture: B,
			at: at(0),
			design: { id: "headphone-hook", version: 3 },
		},
		{
			id: "queue-22",
			title: "Drawer divider x4",
			printer: null,
			state: "queued",
			note: "Needs PETG, the AMS holds PLA",
			minutes: 412,
			grams: 140,
			filament: "PETG HF",
			progress: null,
			picture: null,
			at: at(0.1),
			design: null,
		},
	],
	printing: [
		{
			id: "queue-20",
			title: "Shelf bracket",
			printer: "P1S",
			state: "printing",
			note: "47 min left",
			minutes: 122,
			grams: 61,
			filament: "PLA Basic",
			progress: 62,
			picture: A,
			at: at(0.05),
			design: { id: "shelf-bracket", version: 4 },
		},
	],
	done: [
		{
			id: "queue-19",
			fileId: 1_000_019,
			sliced: { mode: "standard", filament: "Bambu PLA Basic @BBL P1S", profile: "Bambu Lab P1S 0.4 nozzle" },
			title: "Cable clip",
			printer: "P1S",
			state: "completed",
			note: null,
			minutes: 12,
			grams: 2.1,
			filament: "PLA Basic",
			progress: null,
			picture: B,
			at: at(1),
			design: { id: "cable-clip", version: 1 },
		},
		{
			id: "archive-8",
			title: "Vase, spiral mode",
			printer: "P1S",
			state: "failed",
			note: "Came off the plate at layer 41",
			minutes: 190,
			grams: 44,
			filament: "PLA Silk",
			progress: null,
			picture: null,
			at: at(2),
			design: null,
		},
		{
			id: "archive-7",
			title: "Benchy",
			printer: "P1S",
			state: "cancelled",
			note: null,
			minutes: 48,
			grams: 12,
			filament: "PLA Basic",
			progress: null,
			picture: null,
			at: at(6),
			design: null,
		},
	],
});
const sliced = (change: Partial<Slice> = {}): Slice => ({
	id: "c3",
	chat: "7",
	file: "headphone-hook-v3.stl",
	design: { id: "headphone-hook", version: 3 },
	mode: "standard",
	profile: "Bambu Lab P1S 0.4 nozzle",
	filament: "Bambu PLA Basic @BBL P1S 0.4 nozzle",
	status: "done",
	stage: null,
	progress: 100,
	minutes: 134,
	grams: 38.4,
	libraryFileId: 82,
	at: at(0.05),
	...change,
});
const noDraft = (): Draft => ({ revision: Date.now(), name: "", base: null, bodies: 0, parameters: [], undo: 0, redo: 0, problems: [] });
const talk = (id: string, title: string, entries: ChatEntry[] = [], daysAgo = 0): Talk => ({
	id,
	title,
	at: Date.now() - daysAgo * day,
	startedBy: undefined,
	entries,
	open: null,
	draft: [],
	busy: false,
	modeling: false,
	failure: undefined,
	queued: [],
	timers: [],
});
/** Parts from several shops, one without a link, and a project with nothing left to buy. */
const part = (id: string, name: string, quantity: number, url: string, change: Partial<Project["parts"][number]> = {}) => ({
	id,
	name,
	variant: "",
	quantity,
	owned: false,
	source: "",
	url,
	...change,
});
const projects = (): Project[] => [
	{
		id: "lamp",
		revision: 1,
		name: "Desk lamp",
		brief: "A lamp for the desk that hides its cable.",
		chats: ["3"],
		// The box and the clip follow their design from version to version, and the clip was printed. The hook is kept at one its design has left.
		designs: [
			{ design: "cable-box", version: 1, follows: true, requirement: "" },
			{ design: "headphone-hook", version: 2, requirement: "Holds the cable" },
			{ design: "cable-clip", version: 1, follows: true, requirement: "" },
		],
		notes: [
			{ id: "n1", text: "The strip is 10 mm wide.", source: "You said" },
			{ id: "n2", text: "The box grew to 130 mm for the board.", source: "Cable box v1" },
		],
		parts: [
			part("board", "ESP32-C3 board", 1, "https://pl.aliexpress.com/item/1005004.html", {
				links: ["https://www.amazon.de/dp/B0B1"],
				cost: "€4",
				// Sits half in the box's wall, which the check of the page finds.
				reference: { design: "cable-box", x: 20, y: 4, z: 2, width: 22, depth: 12, height: 4, holes: [] },
			}),
			part("strip", "LED strip", 1, "https://www.amazon.co.uk/dp/B0C2", { variant: "Warm white, 1 m" }),
			part("inserts", "M3 heat-set inserts", 12, "https://aliexpress.com/item/1005005.html"),
			part("cable", "USB-C cable", 1, "https://www.amazon.com/dp/B0D3", { owned: true }),
		],
	},
	{
		id: "plant",
		revision: 1,
		name: "Plant monitor",
		chats: [],
		designs: [],
		parts: [
			part("sensor", "Soil moisture sensor", 2, "https://botland.com.pl/czujniki/1234.html"),
			part("cell", "18650 cell", 1, ""),
			part("pico", "Raspberry Pi Pico W", 1, "https://amzn.eu/d/abc", {
				links: ["https://botland.com.pl/raspberry-pi/5678.html"],
				source: "https://datasheets.raspberrypi.com/picow/pico-w-datasheet.pdf",
				// Known, and in no design yet. Nobody has said how thick it is.
				reference: {
					x: 0,
					y: 0,
					z: 0,
					unplaced: true,
					width: 51,
					depth: 21,
					height: 3.9,
					holes: [
						{ x: 2, y: 4.8, diameter: 2.1 },
						{ x: 2, y: 16.2, diameter: 2.1 },
						{ x: 49, y: 4.8, diameter: 2.1 },
						{ x: 49, y: 16.2, diameter: 2.1 },
					],
					ports: [{ name: "USB", face: "left", across: 10.5, up: 2.4, width: 8, height: 3, out: 1.3 }],
					checked: ["Width", "Depth", "USB sticks out"].map((size) => ({ size, by: "maker" as const })),
				},
			}),
		],
	},
	{ id: "drawers", revision: 1, name: "Drawer dividers", chats: [], designs: [], parts: [part("felt", "Felt pads", 8, "", { owned: true })] },
	// A one-off: nothing but its design.
	{ id: "guide", revision: 1, name: "Drill guide", chats: [], designs: [{ design: "drill-guide", version: 1, follows: true, requirement: "" }], parts: [] },
];
function reset(empty = false) {
	for (const timer of timers) clearTimeout(timer);
	timers = [];
	for (const { timers } of s?.chats ?? []) for (const timer of timers) clearTimeout(timer);
	fails = {};
	log = [];
	attachments = [];
	s = {
		races: [],
		chats: empty
			? []
			: [
					talk("7", "I want a hook for my headphones that slides over the edge of a 25 mm desk. No screws.", history()),
					talk(
						"5",
						"Drawer dividers for the workshop",
						[{ id: "g1", type: "user", text: "The drawer dividers slid right in with 0.35 mm clearance on each side in PETG.", files: [], pictures: [] }],
						1,
					),
					talk(
						"3",
						"What is the printer doing?",
						[
							{ id: "f1", type: "user", text: "What is the printer doing?", files: [], pictures: [] },
							{ id: "f2", type: "assistant", parts: [{ type: "text", text: "The P1S is idle with PETG loaded." }] },
							{ id: "f3", type: "user", text: "What clearance worked for my dividers last time?", files: [], pictures: [] },
							{ id: "f4", type: "assistant", parts: [{ type: "call", name: "read_thread", id: "past", args: { thread_id: "5" } }] },
							{
								id: "f5",
								type: "result",
								callId: "past",
								isError: false,
								text: JSON.stringify({ thread_id: "5", title: "Drawer dividers for the workshop" }),
								pictures: [],
							},
							{ id: "f6", type: "assistant", parts: [{ type: "text", text: "**0.35 mm on each side.** You said the PETG dividers slid right in." }] },
						],
						4,
					),
				],
		designs: empty ? [] : designs(),
		board: empty ? { planned: [], printing: [], done: [] } : board(),
		slices: empty
			? []
			: [
					sliced(),
					sliced({ id: "clip", file: "cable-clip-v1.stl", design: { id: "cable-clip", version: 1 }, libraryFileId: 1_000_019, minutes: 12, grams: 2.1 }),
				],
		projects: empty ? [] : projects(),
		deleted: empty
			? []
			: [{ id: "gone-fan", name: "Quiet fan mount", designs: 2, until: new Date(Date.now() + 5.5 * 86_400_000).toISOString(), projects: [], gone: [] }],
		account: defaultAccount(true, false),
		agents: planModels(),
		connection: { step: "ready", printers: [{ id: 1, name: "Workshop", model: "P1S", state: "ready" }], slicer: true },
		claude: { count: 0 },
		prints: empty
			? {}
			: {
					40: {
						chat: "7",
						queueItemId: 19,
						local: { fileId: 1_000_019, nozzle: "0.4", material: "PLA", source: { design: "cable-clip", version: 1 } },
						facts: { ...facts, file: "cable-clip-v1.gcode.3mf", minutes: 12, grams: 2.1 },
						status: "done",
						note: "Finished printing",
						progress: null,
						finished: { state: "completed", at: at(1) },
					},
					41: {
						chat: "7",
						queueItemId: 21,
						local: { fileId: 82, nozzle: "0.4", material: "PLA", source: { design: "headphone-hook", version: 3 } },
						facts,
						status: "awaiting_approval",
						camera: "api/printers/1/camera.jpg",
						note: "Waiting for your approval",
						progress: null,
					},
				},
	};
	isAlone = false;
	found = undefined;
	saved.clear();
	disconnect();
}
function disconnect() {
	for (const { response } of clients) response.end();
	clients.clear();
}
reset();

const emit = <K extends keyof Events>({ response }: Client, type: K, data: Events[K]) => response.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
function connectClaude() {
	s.claude = { count: s.claude.count };
	s.agents = claudeModels(s.account.signedIn);
	const providers = s.account.providers.map((p) => (p.id === "claude-code" ? { id: p.id, name: p.name, auth: p.auth, connected: true } : p));
	s.account = { signedIn: true, providers };
	clients.forEach((client) => emit(client, "account", s.account));
}
const QUESTION = {
	text: "Custom keycaps it is. What should be embossed on them?",
	replies: ["Animals", "Simple shapes", "Symbols", "A mix, you pick what prints best at this size"],
};
/** Pauses the chat on a call that asks the person, as `ask_dimensions` does. */
export function ask(id: string, ask: NonNullable<ChatUpdate["ask"]>) {
	const chat = s.chats.find((chat) => chat.id === id)!;
	chat.ask = ask;
	chat.busy = true;
	all();
}
function update(client: Client) {
	const chat = s.chats.find(({ id }) => id === client.chat);
	if (client.chat === null) return;
	if (!chat) return emit(client, "chat", null);
	const entries = chat.entries.filter(({ id }) => !client.sent.has(id));
	for (const { id } of entries) client.sent.add(id);
	const { draft, busy, modeling, failure, queued, ask } = chat;
	emit(client, "chat", { entries, draft, busy, ...(ask && { ask }), ...(modeling && { modeling }), ...(failure && { failure }), queued });
}
const list = (): Chat[] =>
	s.chats.map(({ id, title, at, busy, archived = false, agent }) => ({ id, title, at, busy, archived, ...(agent && { agent }) })).sort((a, b) => b.at - a.at);
const all = () =>
	clients.forEach((client) => {
		update(client);
		emit(client, "chats", list());
	});
const racesOf = (chat: string | null) => s.races.filter((race) => race.chat === chat);
const races = () => clients.forEach((client) => emit(client, "races", racesOf(client.chat)));
const prints = () => clients.forEach((client) => emit(client, "prints", s.prints));
const openDesign = (chat: Talk, change: Partial<Draft>, steps?: number) => {
	const before = chat.open ?? noDraft();
	chat.open = { ...before, ...change, revision: before.revision + 1 };
	clients.forEach((client) => client.chat === chat.id && emit(client, "draft", steps ? { ...chat.open!, steps } : chat.open));
};
const slice = (change: Partial<Slice>) => {
	s.slices = [{ ...s.slices[0]!, ...change }, ...s.slices.slice(1)];
	clients.forEach((client) => emit(client, "slices", s.slices));
};
const later = (ms: number, f: () => void, on = timers) => void on.push(setTimeout(f, ms));
function answer(chat: Talk, text: string) {
	const soon = (ms: number, f: () => void) => later(ms, f, chat.timers);
	chat.busy = true;
	chat.failure = undefined;
	all();
	// A question about a named part gets what web search finds, with its sources.
	const sourced = `The 2.13" e-Paper HAT board is **65 x 30.2 mm**, and the display's active area is 48.55 x 23.71 mm ([Waveshare wiki](https://www.waveshare.com/wiki/2.13inch_e-Paper_HAT)).\n\nI'll give the case 0.4 mm of clearance around the board. It costs about $15 at [Waveshare's shop](https://www.waveshare.com/2.13inch-e-paper-hat.htm).`;
	// Short columns next to a long one, as on a parts list.
	const placed = `Here is where each sensor sits:\n\n| Position | Part | Why there |\n| --- | --- | --- |\n| Back right | [Sensirion SPS30](https://sensirion.com/products/catalog/SPS30) | Its fan pulls air in through the side vents and out at the back, away from the other sensors, so it never measures its own exhaust. |\n| Front left | [Adafruit SHT45 breakout #5665](https://www.adafruit.com/product/5665) | Farthest from the Pico W and the fan, which both warm the air, so the temperature reads true. |\n| Top centre | SCD41 | Under the vent in the lid, where fresh air reaches it first. |`;
	const words = (
		/e-paper/i.test(text)
			? sourced
			: /sensor/i.test(text)
				? placed
				: text.startsWith("Measured: ")
					? `Thanks. I'll size it from those measurements and mark the photo estimates as approximate, so check those fits by hand first.`
					: /^About .* \(.*\): /.test(text)
						? `I see where you drew. I'll open up the lip there by 0.4 mm in version 4 and keep the rest as it is.`
						: `Right. The hook **clears** the desk by 0.3 mm on each side, so it should slide on without sanding.\n\n1. Print it on its side\n2. Let the plate cool before you pull it off\n3. Try it on the desk\n\nIf it wobbles, I'll take 0.1 mm off the clearance and cut version 4.`
	).split(" ");
	if (/fail/.test(text))
		return soon(600, () => {
			chat.busy = false;
			chat.failure = "The model is overloaded. Send the message again in a minute.";
			all();
		});
	const call = { type: "call" as const, id: id(), name: "get_printer_status", args: { printer_id: 1 } };
	soon(400, () => {
		chat.draft = [call];
		all();
	});
	soon(1200, () => {
		chat.entries.push(
			{ id: id(), type: "assistant", parts: [call] },
			{
				id: id(),
				type: "result",
				callId: call.id,
				text: JSON.stringify({ state: "IDLE", nozzle: 24, bed: 23, door: "closed" }),
				isError: false,
				pictures: [],
			},
		);
		chat.draft = [];
		all();
	});
	words.forEach((_, i) =>
		soon(1400 + i * 60, () => {
			chat.draft = [{ type: "text", text: words.slice(0, i + 1).join(" ") }];
			all();
		}),
	);
	soon(1500 + words.length * 60, () => {
		chat.entries.push({ id: id(), type: "assistant", parts: [{ type: "text", text: words.join(" ") }] });
		chat.draft = [];
		chat.busy = false;
		all();
	});
}
/** The agent's paused call ends with `text`, then says `after`. */
function answered(chat: Talk, text: string, after: string, rest: Partial<Extract<ChatEntry, { type: "result" }>> = {}) {
	const ask = chat.ask!;
	delete chat.ask;
	chat.entries.push({ id: id(), type: "result", callId: ask.task, text, isError: false, pictures: [], ...rest });
	all();
	later(
		600,
		() => {
			chat.entries.push({ id: id(), type: "assistant", parts: [{ type: "text", text: after }] });
			chat.busy = false;
			all();
		},
		chat.timers,
	);
}
/** One message through every step: a design, its slicing and the card that asks to print it. */
function job(chat: Talk) {
	const soon = (ms: number, f: () => void) => later(ms, f, chat.timers);
	chat.busy = true;
	const call = (name: string, args: object) => ({ type: "call" as const, id: id(), name, args });
	const result = (part: ReturnType<typeof call>, text: string, rest: object = {}) =>
		chat.entries.push({ id: id(), type: "result", callId: part.id, text, isError: false, pictures: [], ...rest });
	const finish = (part: ReturnType<typeof call>, made: object) => {
		chat.entries.push({ id: id(), type: "assistant", parts: [part] });
		result(part, JSON.stringify(made));
		chat.draft = [];
		all();
	};
	const [make, save, cut] = [call("batch", {}), call("save_version", { name: "Cable hook" }), call("slice_model", { file_id: 90 })];
	chat.entries.push({ id: id(), type: "assistant", parts: [{ type: "text", text: "A hook for one cable, 30 mm wide to start with." }, make] });
	chat.modeling = true;
	all();
	soon(300, () => {
		openDesign(chat, { name: "Cable hook", bodies: 1, parameters: [parameter("span", "30 mm")], undo: 1 }, 3);
	});
	soon(1200, () => openDesign(chat, { parameters: [parameter("span", "40 mm"), parameter("wall", "2.4 mm")], undo: 2 }));
	soon(2200, () => {
		openDesign(chat, { base: { id: "cable-hook", version: 1 } });
		s.designs = [
			{
				id: "cable-hook",
				name: "Cable hook",
				kind: "one-off",
				versions: [{ ...version(1, "First shape.", 0, [40, 20, 4], [A], "cable-hook"), libraryFileId: 90 }],
			},
			...s.designs,
		];
		clients.forEach((client) => emit(client, "designs", null));
		chat.modeling = false;
		result(make, "{}");
		chat.entries.push({ id: id(), type: "assistant", parts: [save] });
		result(save, "{}", { pictures: [A], saved: { design: "cable-hook", version: 1, size: [40, 20, 4] } });
		chat.draft = [cut];
		s.slices = [
			sliced({
				id: cut.id,
				chat: chat.id,
				file: "cable-hook-v1.stl",
				design: { id: "cable-hook", version: 1 },
				status: "slicing",
				progress: null,
				minutes: null,
				grams: null,
				libraryFileId: null,
			}),
			...s.slices,
		];
		all();
		slice({});
	});
	[20, 45, 70, 90].forEach((progress, i) => soon(3000 + i * 900, () => slice({ stage: "Generating infill", progress })));
	const complete = () => {
		slice({ status: "done", progress: 100, minutes: 24, grams: 6.2, libraryFileId: 91 });
		finish(cut, {
			library_file_id: 91,
			name: "cable-hook-v1.gcode.3mf",
			design: { design_id: "cable-hook", version: 1 },
			print_time_minutes: 24,
			filament_grams: 6.2,
		});
		s.prints[42] = {
			chat: chat.id,
			queueItemId: 22,
			local: { fileId: 91, nozzle: "0.4", material: "PLA", source: { design: "cable-hook", version: 1 } },
			facts: { ...facts, file: "cable-hook-v1.gcode.3mf", minutes: 24, grams: 6.2 },
			status: "awaiting_approval",
			note: "Waiting for your approval",
			progress: null,
		};
		prints();
		chat.entries.push({
			id: id(),
			type: "assistant",
			parts: [{ type: "text", text: "It takes 24 minutes and 6.2 g. Press the button when the plate is clear." }],
		});
		chat.busy = false;
		all();
	};
	if (s.holdSlice) s.finishSlice = complete;
	else soon(6800, complete);
}
const set = (job: string, change: Partial<Print>) => {
	Object.assign(s.prints[job]!, change);
	prints();
};
function decide(job: string, allow: boolean) {
	const end = (note: string, text: string, code?: PrintCode) => {
		set(job, { status: "done", note, ...(code && { code }) });
		s.chats.find(({ id }) => id === s.prints[job]!.chat)!.entries.push({ id: id(), type: "event", text, job });
		all();
	};
	if (!allow) return later(300, () => end("Declined", "You said not now, so nothing was printed. It stays in the queue until you approve it."));
	if (s.startProblem) {
		const code = s.startProblem;
		const note = code === "start-unconfirmed" ? "Not clear whether it started" : "Turn on LAN Only Mode, then Developer Mode";
		if (code === "start-unconfirmed") {
			const item = s.board.planned.shift()!;
			s.board.done.unshift({ ...item, state: "unknown", note, code });
		} else Object.assign(s.board.planned[0]!, { note, code });
		return later(300, () => end(note, "Check the printer.", code));
	}
	later(300, () => set(job, { status: "starting", note: "Starting" }));
	later(1500, () => set(job, { status: "waiting", note: "Sending to the printer" }));
	[8, 35, 62, 90].forEach((progress, i) =>
		later(2700 + i * 900, () => set(job, { status: "printing", progress, note: `${Math.round(134 * (1 - progress / 100))} min left` })),
	);
	later(6600, () => end("Finished printing", "headphone-hook finished printing."));
}
const server = createServer(async (request, response) => {
	const { pathname, searchParams } = new URL(request.url!, "http://localhost");
	if (pathname !== "/api/events" && !pathname.startsWith("/fake/")) log.push(`${request.method} ${pathname}`);
	const json = (code: number, body: unknown) => void response.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(body));
	/** `/fake/fail?path=x` makes the next request to x fail. */
	const failsNow = (name: string) => {
		const fail = fails[name];
		delete fails[name];
		return fail;
	};

	if (isAlone && !pathname.startsWith("/fake/")) return serveWeb(pathname.startsWith("/api/") ? "/" : pathname, request, response);
	/** What `/fake/` calls are about: the chat named, or the newest. */
	const chat = s.chats.find(({ id }) => id === searchParams.get("chat")) ?? s.chats[0];

	switch (pathname) {
		case "/fake/alone":
			isAlone = true;
			return json(200, {});
		case "/fake/account":
			s.account = JSON.parse(searchParams.get("is")!) as Account;
			clients.forEach((client) => emit(client, "account", s.account));
			return json(200, {});
		case "/fake/connection": {
			const is = { printers: [], slicer: null, ...JSON.parse(searchParams.get("is")!) } as Connection;
			if (searchParams.has("next")) found = is;
			else {
				s.connection = is;
				clients.forEach((client) => emit(client, "connection", is));
			}
			return json(200, {});
		}
		case "/fake/open":
			openDesign(chat!, {
				name: "Wall plate",
				bodies: 1,
				base: { id: "headphone-hook", version: 3 },
				parameters: [parameter("span", "30 mm"), parameter("wall", "2.4 mm")],
			});
			return json(200, {});
		/** `/fake/suggestions?question` has the agent ask something with its likely answers, not offer next steps. */
		case "/fake/suggestions": {
			const question = searchParams.has("question");
			const callId = id();
			chat!.entries.push(
				{
					id: id(),
					type: "assistant",
					parts: [
						{
							type: "call",
							id: callId,
							name: "suggest_replies",
							args: { replies: question ? QUESTION.replies : ["Retry slicing the board", "Estimate the board with a coarser layer height"] },
						},
					],
				},
				{ id: id(), type: "result", callId, text: "Suggested replies recorded.", isError: false, pictures: [] },
				{
					id: id(),
					type: "assistant",
					parts: [{ type: "text", text: question ? QUESTION.text : "Slicing the board timed out. Nothing was queued or started." }],
				},
			);
			all();
			return json(200, {});
		}
		/** `/fake/ask?tool=ask_markup|ask_dimensions` pauses the chat on the agent asking for it. */
		case "/fake/ask": {
			const tool = searchParams.get("tool");
			const task = id();
			const offer = { name: "Air Cube", project: searchParams.get("project") ?? "", contents: "4 parts to buy and the Air Cube case v1" };
			const racers = ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"].map((model, i) => ({
				provider: "chatgpt",
				providerName: "ChatGPT",
				model,
				name: s.agents.models.find(({ id }) => id === model)!.name,
				why: ["Bold shapes", "Sturdy and simple", "Quick and light"][i]!,
			}));
			const args =
				tool === "offer_race"
					? { title: "Headphone stand", racers }
					: tool === "offer_project"
						? offer
						: tool === "ask_markup"
							? { design: "headphone-hook", version: 3, request: "Draw where it’s too tight" }
							: { title: "Your desk", fields: [{ object: "Desk", label: "Thickness", suggested: 25 }], photo: true };
			chat!.entries.push({
				id: id(),
				type: "assistant",
				parts: [
					{ type: "text", text: searchParams.get("say") ?? "" },
					{ type: "call", id: task, name: tool!, args },
				],
			});
			ask(
				chat!.id,
				tool === "offer_race"
					? { tool, task, title: "Headphone stand", racers }
					: tool === "offer_project"
						? { tool, task, ...offer, name: offer.project ? "Desk lamp" : offer.name }
						: tool === "ask_markup"
							? { tool, task, design: "headphone-hook", version: 3, request: "Draw where it’s too tight" }
							: { tool: "ask_dimensions", task, title: "Your desk", fields: [{ object: "Desk", label: "Thickness", suggested: 25 }], photo: true },
			);
			return json(200, {});
		}
		/** How the race in the chat goes on: `shapes` has designs grow, `first` has one ready, and `over` ends it with one that failed. */
		case "/fake/race": {
			const race = s.races[0]!;
			const to = searchParams.get("to");
			const saved = ["headphone-hook", "spool-dryer-foot", "cable-clip"].map((design) => ({ design, version: 1, size: [60, 38, 40] }));
			for (const [i, racer] of race.racers.entries()) {
				if (to === "shapes" && i < 2) racer.draft = { ...noDraft(), name: "Headphone stand", bodies: 1, parameters: [parameter("span", `${30 + 20 * i} mm`)] };
				if ((to === "first" && i === 1) || (to === "over" && i < 2))
					Object.assign(racer, {
						state: "done",
						saved: saved[i],
						endedAt: race.startedAt + (3 + i) * 60_000,
						said: [
							"A curved arm that holds the headband from below. It prints on its side without supports.",
							"Two flat parts that slide together. 120 mm high.",
						][i],
					});
				if (to === "over" && i === 2) Object.assign(racer, { state: "failed", error: "The model ran out of tokens.", endedAt: race.startedAt + 60_000 });
			}
			if (to === "over") {
				race.endedAt = race.startedAt + 4 * 60_000;
				chat!.entries.push(
					{ id: id(), type: "event", text: "The race is over. 2 of 3 designs are ready.", race: true },
					{ id: id(), type: "assistant", parts: [{ type: "text", text: "I would take the curved one: it holds the headband without a sharp edge." }] },
				);
				all();
			}
			races();
			return json(200, {});
		}
		/** `/fake/models?token` offers one model that doesn't reason, as an API token for gpt-4.1 does. */
		case "/fake/models":
			s.agents = searchParams.has("token") ? tokenModel() : planModels(!searchParams.has("no-recommendations"), searchParams.has("both"));
			if (searchParams.has("both")) s.account = defaultAccount(true, true);
			if (searchParams.has("claude")) {
				s.account = defaultAccount(!searchParams.has("only"));
				s.account.providers.push({ id: "claude-code", name: "Claude Code", auth: "cli", connected: false });
			}
			return json(200, {});
		case "/fake/claude":
			if (searchParams.has("here")) s.claude.here = true;
			if (searchParams.has("ended")) {
				s.claude.ended = true;
				const providers = s.account.providers.map((p) => {
					const { link: _, ...rest } = p;
					return rest;
				});
				s.account = { ...s.account, providers };
				clients.forEach((client) => emit(client, "account", s.account));
			}
			if (searchParams.has("done")) connectClaude();
			return json(200, {});
		case "/fake/reset":
			reset(searchParams.has("empty"));
			s.holdSlice = searchParams.has("hold-slice");
			if (searchParams.has("unconfirmed")) s.startProblem = "start-unconfirmed";
			if (searchParams.has("refused")) s.startProblem = "control-blocked";
			if (s.startProblem) {
				s.prints[41]!.facts = { ...facts, ignoresFilamentCheck: false };
				s.chats[0]!.entries = [
					{ id: "h1", type: "user", text: "Print the headphone hook on the P1S.", files: [], pictures: [] },
					{ id: "h2", type: "assistant", parts: [{ type: "text", text: "The hook is queued. Check the build plate before approving." }] },
				];
			}
			if (searchParams.has("overhang")) {
				s.prints[41]!.warnings = ["The overhang may sag. Try turning on supports or rotating the part."];
				s.prints[41]!.facts = { ...s.prints[41]!.facts, rotation: [90, 0, 0] };
			}
			return json(200, {});
		case "/fake/finish-slice":
			s.finishSlice?.();
			delete s.finishSlice;
			return json(200, {});
		/** Fifty newer slicings pushed these out of the recent list. */
		case "/fake/older-slices":
			s.slices = [];
			return json(200, {});
		case "/fake/drop":
			disconnect();
			return json(200, {});
		/** Planned pauses: two sliced into the card's file, one of them without a reason, one scheduled in the print that runs, and with `?waiting` that print waits at it. */
		case "/fake/pauses": {
			s.prints[41]!.facts.pauses = [
				{ layer: 42, minutes: 96, reason: "Load the white filament" },
				{ layer: 70, minutes: 150 },
			];
			const [running] = s.board.printing;
			Object.assign(
				running!,
				searchParams.has("waiting")
					? { halted: "planned", note: "Paused as planned. Put the magnets in, then Resume", printerId: 1, pauses: undefined }
					: { printerId: 1, pauses: [{ layer: 61, at: new Date(Date.now() + 38 * 60_000).toISOString(), id: 7, reason: "Put the magnets in" }] },
			);
			if (searchParams.has("waiting"))
				s.connection.printers[0] = { ...s.connection.printers[0]!, state: "busy", job: { name: "Shelf bracket", paused: true, progress: 62, minutesLeft: 47 } };
			prints();
			return json(200, {});
		}
		/** The agent plans to come back to a print, and with `?woke` has come back and found something. */
		case "/fake/wake": {
			const note = "Look at the first layer of the shelf bracket through the camera, and say if a corner lifts";
			if (searchParams.has("woke"))
				chat!.entries.push(
					{ id: id(), type: "event", text: `Came back: ${note}`, wake: true },
					{
						id: id(),
						type: "assistant",
						parts: [{ type: "text", text: "The front left corner has lifted a little. I left it running: pause it on the Printing page if you want to stop." }],
					},
				);
			else {
				const call = { type: "call" as const, id: id(), name: "sleep", args: { minutes: 6, note } };
				chat!.entries.push(
					{ id: id(), type: "assistant", parts: [{ type: "text", text: "I’ll look at the first layer in a few minutes." }, call] },
					{
						id: id(),
						type: "result",
						callId: call.id,
						text: JSON.stringify({ wakes_at: "18:36", in_minutes: 6, at: new Date(Date.now() + 6 * 60_000).toISOString(), note }),
						isError: false,
						pictures: [],
					},
				);
			}
			all();
			return json(200, {});
		}
		/** No print runs, ended or waits, and there are more chats. The latest made no design. */
		case "/fake/quiet":
			s.prints = {};
			s.board = { planned: [], printing: [], done: [] };
			s.chats.push(
				talk("9", "Will PETG hold up in a hot car?"),
				talk("2", "A tray for the soldering iron", [], 9),
				talk("1", "Name tags for the pantry jars", [], 30),
			);
			prints();
			all();
			return json(200, {});
		case "/fake/fail":
			fails[searchParams.get("path")!] = true;
			return json(200, {});
		case "/fake/log":
			return json(200, log);
		case "/fake/busy":
			chat!.busy = true;
			chat!.draft = [{ type: "text", text: "Checking the spool" }];
			chat!.queued = [{ text: "And use the textured plate, please", files: [] }];
			all();
			return json(200, {});
		/** `/fake/design` shows a design at work, `?done` saves it, and `?aborted` stops it. */
		case "/fake/design": {
			if (!chat!.modeling) {
				chat!.busy = true;
				chat!.modeling = true;
				chat!.entries.push({
					id: id(),
					type: "assistant",
					parts: [{ type: "call", id: "d1", name: "batch", args: { commands: [{ command: "solid.box", params: { length: 62, width: 40, height: 48 } }] } }],
				});
			}
			if (searchParams.has("done")) {
				chat!.modeling = false;
				chat!.busy = false;
				chat!.entries.push(
					{ id: id(), type: "result", callId: "d1", text: '{"completed":1}', isError: false, pictures: [] },
					{ id: id(), type: "assistant", parts: [{ type: "call", id: "d2", name: "save_version", args: { name: "Headphone hook" } }] },
					{
						id: id(),
						type: "result",
						callId: "d2",
						text: '{"design_id":"headphone-hook"}',
						isError: false,
						pictures: [B],
						saved: { design: "headphone-hook", version: 3, size: [62, 40, 48] },
					},
				);
			}
			if (searchParams.has("aborted")) {
				chat!.modeling = false;
				chat!.busy = false;
				chat!.entries.push({
					id: id(),
					type: "result",
					callId: "d1",
					text: "<harness>\n[error] Tool batch was aborted\n</harness>",
					isError: true,
					pictures: [],
				});
			}
			all();
			return json(200, {});
		}
		/**
		 * A reply that read `?past=5,5,3`, each read on its own, and is still at work. `?also` takes other steps twice, and
		 * `?failed` fails to read one more. `?done` ends the reply.
		 */
		case "/fake/recalls": {
			const did = (name: string, args: object, result: object) => {
				const call = id();
				chat!.entries.push(
					{ id: id(), type: "assistant", parts: [{ type: "call", id: call, name, args }] },
					{ id: id(), type: "result", callId: call, text: "", isError: false, pictures: [], ...result },
				);
			};
			if (!chat!.busy) chat!.entries.push({ id: id(), type: "user", text: "How many screws do I need for all of it?", files: [], pictures: [] });
			chat!.busy = true;
			for (const past of searchParams.get("past")?.split(",") ?? [])
				did("read_thread", {}, { text: JSON.stringify({ thread_id: past, title: s.chats.find(({ id }) => id === past)!.title }) });
			if (searchParams.has("also"))
				for (const text of ["Noted in Air Cube.", "Already noted."]) {
					did("show_checks", {}, { visual: { kind: "checks", design: "headphone-hook", version: 3 } });
					did(
						"check_assembly",
						{},
						{ visual: { kind: "project", id: "lamp", revision: 1, name: "Desk lamp", assembly: { pin: "cable-box.v1", version: 1, review: 1, unknown: 0 } } },
					);
					did("note_project", { project: "cube", text: "It needs eight M3 screws." }, { text });
				}
			if (searchParams.has("failed")) did("read_thread", {}, { text: "<harness>\n[error] Tool batch was aborted\n</harness>", isError: true });
			if (searchParams.has("done")) {
				chat!.busy = false;
				chat!.entries.push({ id: id(), type: "assistant", parts: [{ type: "text", text: "Eight M3 screws, and two spare." }] });
			}
			all();
			return json(200, {});
		}
		/** Requests that each ended in a design: the agent corrected the hook twice on its own, and the box has an assembly and a project. `?times` repeats them. */
		case "/fake/requests": {
			const push = (entry: Record<string, unknown>) => chat!.entries.push({ id: id(), ...entry } as ChatEntry);
			const did = (text: string, name: string, result: object) => {
				const call = id();
				push({ type: "assistant", parts: [...(text ? [{ type: "text", text }] : []), { type: "call", id: call, name, args: {} }] });
				push({ type: "result", callId: call, text: "", isError: false, pictures: [], ...result });
			};
			const saves = (design: string, version: number) => {
				const { size, pictures } = s.designs.find(({ id }) => id === design)!.versions.find(({ number }) => number === version)!;
				did("", "save_version", { pictures: [pictures[0]!], saved: { design, version, size } });
			};
			const asks = (text: string) => push({ type: "user", text, files: [], pictures: [] });
			for (let time = 0; time < Number(searchParams.get("times") ?? 1); time++) {
				asks("A box for my cables, with a lid.");
				did("A box with a lid that clicks on.", "batch", {});
				saves("cable-box", 1);
				did("", "make_instructions", { visual: { kind: "instructions", design: "cable-box", version: 1, id: "c".repeat(32) } });
				did("", "save_project", { visual: { kind: "project", id: "lamp", revision: 1, name: "Desk lamp" } });
				push({ type: "assistant", parts: [{ type: "text", text: "The box holds six cables." }] });
				asks("Now a hook for my headphones.");
				did("A hook for a 25 mm desk.", "batch", {});
				saves("headphone-hook", 1);
				did("The first check flagged a tight opening. I’ll widen it.", "batch", {});
				saves("headphone-hook", 2);
				did("The lip is still thin, so I’ll make it 4 mm.", "batch", {});
				saves("headphone-hook", 3);
				push({ type: "assistant", parts: [{ type: "text", text: "The hook slides over the desk and prints on its side." }] });
			}
			all();
			return json(200, {});
		}
		case "/api/events": {
			if (failsNow("events")) return void response.writeHead(502).end();
			response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" }).write("retry: 300\n\n");
			const client = { response, chat: searchParams.get("chat"), sent: new Set<string>() };
			clients.add(client);
			request.on("close", () => clients.delete(client));
			emit(client, "account", s.account);
			emit(client, "connection", s.connection);
			update(client);
			emit(client, "prints", s.prints);
			for (const { id, open } of s.chats) if (id === client.chat) emit(client, "draft", open);
			emit(client, "races", racesOf(client.chat));
			emit(client, "slices", s.slices);
			emit(client, "chats", list());
			return;
		}
		case "/api/health":
			return json(200, { signedIn: s.account.signedIn });
		case "/api/chat-model":
			if (request.method === "GET") return json(200, s.agents);
			break;
		case "/api/designs":
			if (request.method === "GET") return json(200, s.designs);
			break;
		case "/api/projects":
			if (request.method === "GET") return json(200, s.projects);
			break;
		case "/api/projects/deleted":
			return json(
				200,
				s.deleted.map(({ projects: _projects, gone: _gone, ...item }) => item),
			);
		case "/api/queue/printers":
			return json(200, [{ id: 1, name: "Workshop", profile: "Bambu Lab P1S 0.4 nozzle", trays: [], filaments: [] }]);
		case "/api/filaments":
			return json(200, [{ name: "Acme Silk @BBL X1", label: "Acme Silk", type: "PLA", vendor: "Acme", printers: ["Bambu Lab P1S 0.4 nozzle"] }]);
		case "/api/board":
			return fails.board ? json(500, { error: "No board" }) : json(200, s.board);
	}
	if (pathname.startsWith("/api/pictures/") || pathname === "/api/printers/1/camera.jpg" || /^\/api\/designs\/.*\.png$/.test(pathname))
		return void response
			.writeHead(200, { "Content-Type": "image/jpeg" })
			.end(await readFile(join(import.meta.dirname, "fixtures", `${pathname.endsWith("a") ? "a" : "b"}.jpg`)));
	const binary = (name: string, data: Buffer | string) =>
		void response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${name}"` }).end(data);
	if (pathname.startsWith("/api/draft/")) {
		const [, step] = /\/step-(\d)\.stl$/.exec(pathname) ?? [];
		if (step) return binary("step.stl", box([30, 20, (4 * Number(step)) / 3]));
		const racer = s.races.flatMap((race) => race.racers).find(({ chat, draft }) => pathname.startsWith(`/api/draft/${chat}/${draft?.revision}/`));
		if (racer && pathname.endsWith(".png"))
			return void response.writeHead(200, { "Content-Type": "image/jpeg" }).end(await readFile(join(import.meta.dirname, "fixtures/a.jpg")));
		if (racer) return binary("model.stl", box([width(racer.draft!.parameters), 20, 24]));
		const open = s.chats.find(({ id, open }) => pathname === `/api/draft/${id}/${open?.revision}/model.stl`)?.open;
		return open ? binary("model.stl", box([width(open.parameters), 20, 4])) : json(404, { error: "Not found" });
	}
	const part = /^\/api\/instructions\/c{32}\/([0-3])\.stl$/.exec(pathname)?.[1];
	if (part)
		return binary("part.stl", [box([60, 40, 20]), box([22, 12, 4], [19, 14, 2]), box([60, 40, 3], [0, 0, 20]), box([10, 10, 6], [25, 15, 23])][Number(part)]!);
	if (pathname.startsWith("/api/gcode/")) return binary("headphone-hook_v3.gcode", layers());
	if (/^\/api\/designs\/.*\.stl$/.test(pathname)) return binary("model.stl", box([30, 20, 4]));
	if (/^\/api\/designs\/.*\.json$/.test(pathname))
		return binary("model.json", JSON.stringify(saved.get(pathname) ?? { ...(await plate()), ...(pathname.startsWith("/api/designs/dg/") && { params: [] }) }));
	if (pathname.startsWith("/api/designs/") && request.method === "GET")
		return void response
			.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${pathname.split("/").pop()}"` })
			.end("solid x\nendsolid x");
	if (request.method === "POST") {
		const body = new Response(Readable.toWeb(request) as ReadableStream, { headers: { "Content-Type": request.headers["content-type"] ?? "" } });
		const name = pathname.slice("/api/".length);
		const form = name === "messages" || name === "markup" ? await body.formData() : undefined;
		const data = form ? undefined : ((await body.json()) as any);
		const startedBy = form?.get("id");
		if (form && typeof startedBy === "string") log.push(`id ${startedBy}`);
		const zone = form?.get("zone");
		if (typeof zone === "string") log.push(`zone ${zone}`);
		if (failsNow(name)) return json(500, { error: "The studio is restarting. Try again in a moment." });
		if (form && name === "markup") {
			const chat = s.chats.find(({ id }) => id === form.get("chat"))!;
			const drew = form.get("file") instanceof File;
			if (drew) attachments = [form.get("file") as File];
			answered(
				chat,
				drew ? "The user's drawing on headphone-hook v3, in pink over the model as they turned it:" : "The user closed it without drawing.",
				drew
					? "Got it: the inside of the lip, where you drew. I'll widen the gap there by 0.4 mm in version 4."
					: "All right. Tell me in words where it pinches.",
				drew ? { pictures: [A] } : {},
			);
			return json(200, {});
		}
		if (form) {
			const text = form.get("text") ?? "";
			if (typeof text !== "string" || typeof startedBy !== "string") return json(400, { error: "Invalid message" });
			const files = form.getAll("files") as File[];
			const references = form.getAll("reference").map((key): MessageReference => {
				const [kind, id, version] = (key as string).split(":");
				if (kind === "chat") return { kind, id: id!, name: s.chats.find((c) => c.id === id)!.title };
				if (kind === "design") return { kind, id: id!, name: s.designs.find((d) => d.id === id)!.name, version: Number(version) };
				return { kind: "project", id: id!, name: s.projects.find((p) => p.id === id)!.name };
			});
			attachments = files;
			let chat = s.chats.find(({ id, ...chat }) => (form.has("chat") ? id === form.get("chat") : chat.startedBy === startedBy));
			if (!chat) {
				const field = (name: string) => form.get(name) as string | null;
				const agent = changePick({}, { provider: field("provider") ?? "", model: field("model") ?? "", effort: (field("effort") ?? "") as Effort });
				s.chats.push(
					(chat = { ...talk(String(n++), text || files.map((file) => file.name).join(", ")), startedBy, ...(Object.keys(agent).length && { agent }) }),
				);
				log.push(`agent ${JSON.stringify(agent)}`);
				// A chat started on a project's page belongs to it.
				const home = s.projects.find(({ id }) => id === field("project"));
				if (home) {
					home.chats.push(chat.id);
					home.revision++;
					clients.forEach((client) => emit(client, "projects", null));
				}
			}
			chat.at = Date.now();
			chat.archived = false;
			chat.entries.push({
				id: id(),
				type: "user",
				text,
				references,
				files: files.map((file) => file.name),
				pictures: files.some((file) => file.type.startsWith("image/")) ? [A] : [],
			});
			if (/^Design .* and print it/.test(text)) job(chat);
			else answer(chat, text);
			return json(200, { chat: chat.id });
		}
		// The real mesh check, and a repair that saves a new design.
		// A saved version's STL is the same box as its download.
		const mesh = () => (data.stl ? Buffer.from(data.stl, "base64") : box([30, 20, 4]));
		if (name === "remix/inspect") return json(200, analyse(mesh()).report);
		if (name === "queue/cancel-pause" || name === "queue/resume") {
			const [running] = s.board.printing;
			if (name === "queue/resume") Object.assign(running!, { halted: undefined, note: "47 min left" });
			else running!.pauses = (running!.pauses ?? []).filter(({ id }) => id !== data.pause);
			return json(200, {});
		}
		if (name === "remix/preview")
			return later(120, () =>
				json(200, { stl: mesh().toString("base64"), hash: "a".repeat(64), report: analyse(mesh()).report, note: "Repaired mesh from imported STL." }),
			);
		if (name === "remix/save") {
			const slug = data.name.toLowerCase().replaceAll(" ", "-");
			s.designs = [
				{ id: slug, name: data.name, kind: "one-off", versions: [version(1, "Repaired mesh from imported STL.", 0, [30, 20, 10], [A], slug)] },
				...s.designs,
			];
			clients.forEach((client) => emit(client, "designs", null));
			return json(200, { design: slug, version: 1 });
		}
		if (name === "cad") {
			const { source, parameters, file } = data as RebuildRequest;
			// A version's own source, so that a plain shape opens without dimensions.
			const opened = file?.name.endsWith(".json") ? JSON.parse(Buffer.from(file.base64, "base64").toString()) : undefined;
			const design = (source ?? opened ?? (await plate())) as Awaited<ReturnType<typeof plate>>;
			const params = design.params.map((param) => ({ ...param, expr: parameters[param.name] ?? param.expr }));
			if (params.some(({ expr }) => Number.isNaN(parseFloat(expr)))) return json(400, { error: "That isn't a number or an expression." });
			const rows = params.map(({ name, expr }) => parameter(name, expr));
			return later(120, () => json(200, { source: { ...design, params }, stl: box([width(rows), 20, 4]).toString("base64"), parameters: rows, problems: [] }));
		}
		if (name === "designs/go") {
			const { design, to } = data as { design: string; to: number };
			s.designs = s.designs.map((other) => (other.id === design ? { ...other, ...goneTo(other, to) } : other));
			clients.forEach((client) => emit(client, "designs", null));
		}
		if (name === "designs/place") {
			const { design, project, copy } = data as Placement;
			const original = s.designs.find(({ id }) => id === design)!;
			const placed = copy ? `${design}-2` : design;
			if (copy) s.designs = [{ ...original, id: placed }, ...s.designs];
			else s.projects = s.projects.map((other) => ({ ...other, designs: other.designs.filter((link) => link.design !== design) }));
			const target: Project = s.projects.find(({ id }) => id === project) ?? {
				id: "new-" + n++,
				revision: 0,
				name: original.name,
				chats: [],
				designs: [],
				parts: [],
			};
			const link = { design: placed, version: original.versions[0]!.number, follows: true, requirement: "" };
			const saved = { ...target, revision: target.revision + 1, designs: [...target.designs, link] };
			s.projects = [saved, ...s.projects.filter(({ id }) => id !== saved.id)];
			for (const topic of ["projects", "designs"] as const) clients.forEach((client) => emit(client, topic, null));
			return json(200, saved);
		}
		const until = new Date(Date.now() + 30 * 86_400_000).toISOString();
		if (name === "projects/restore") {
			const back = s.deleted.find(({ id }) => id === data.id)!;
			s.deleted = s.deleted.filter((item) => item !== back);
			s.projects = [...back.projects, ...s.projects];
			s.designs = [...back.gone, ...s.designs];
			for (const topic of ["projects", "designs"] as const) clients.forEach((client) => emit(client, topic, null));
		}
		if (name === "projects/delete") {
			const gone = s.projects.find(({ id }) => id === data.id)!;
			const designs = s.designs.filter(({ id }) => gone.designs.some(({ design }) => design === id));
			s.deleted = [{ id: `gone-${gone.id}`, name: gone.name, designs: designs.length, until, projects: [gone], gone: designs }, ...s.deleted];
			s.projects = s.projects.filter((project) => project !== gone);
			s.designs = s.designs.filter(({ id }) => !gone.designs.some(({ design }) => design === id));
			for (const topic of ["projects", "designs"] as const) clients.forEach((client) => emit(client, topic, null));
		}
		if (name === "designs/delete") {
			const gone = s.designs.filter(({ id }) => id === data.design);
			s.deleted = [{ id: `gone-${data.design}`, name: gone[0]!.name, design: data.design, designs: 1, until, projects: [], gone }, ...s.deleted];
			clients.forEach((client) => emit(client, "projects", null));
			s.designs = s.designs.filter(({ id }) => id !== data.design);
			clients.forEach((client) => emit(client, "designs", null));
		}
		if (name === "designs") {
			const { design, name: title, kind, note, source, base, newest: seen = base, anyway } = data as SaveRequest;
			const known = s.designs.find(({ id }) => id === design);
			const newest = known?.versions[0]!.number ?? 0;
			if (known && newest !== seen && !anyway) return json(409, { error: `v${newest} was saved since you opened v${base}.` });
			const slug = known?.id ?? title.toLowerCase().replaceAll(" ", "-");
			const next = {
				...version(newest + 1, note, 0, [30, 20, 4], [A], slug),
				...(base && { from: base, chat: known?.versions.find(({ number }) => number === base)?.chat ?? null }),
			};
			saved.set(`/${next.source}`, source);
			s.designs = [
				{ id: slug, name: title, kind, current: newest + 1, tip: newest + 1, versions: [next, ...(known?.versions ?? [])] },
				...s.designs.filter((other) => other !== known),
			];
			clients.forEach((client) => emit(client, "designs", null));
			return json(200, { design: slug, version: newest + 1 });
		}
		if (name === "draft") {
			const chat = s.chats.find(({ id }) => id === data.chat);
			const open = chat?.open;
			if (!chat || !open || chat.busy || data.revision !== open.revision) return json(400, { error: "The design has changed since. Look again." });
			openDesign(
				chat,
				"step" in data
					? { undo: open.undo + (data.step === "back" ? -1 : 1), redo: open.redo + (data.step === "back" ? 1 : -1) }
					: { undo: open.undo + 1, redo: 0, parameters: open.parameters.map(({ name, expression }) => parameter(name, data.parameters[name] ?? expression)) },
			);
		}
		if (name === "token") {
			if (data.key !== "test-only") return json(400, { error: "Check your token." });
			const providers = s.account.providers.map((provider) => (provider.id === (data.provider ?? "openai-api") ? { ...provider, connected: true } : provider));
			s.account = { signedIn: providers.some((provider) => provider.connected), providers };
			clients.forEach((client) => emit(client, "account", s.account));
		}
		// `/fake/fail?path=claude` starts without the CLI, and `path=claude-login` signed out. The code is good#code, and with
		// `/fake/claude?here` the browser is on the studio's computer, where `/fake/claude?done` comes back from Claude.
		if (name === "claude-code") {
			const { link, here } = s.claude;
			const row = s.account.providers.find((p) => p.id === "claude-code")!;
			const show = (next?: string) => {
				s.claude = { count: s.claude.count, ...(here && { here }), ...(next && { link: next }) };
				const { link: _, ...rest } = row;
				s.account = { ...s.account, providers: s.account.providers.map((p) => (p === row ? { ...rest, ...(next && { link: next }) } : p)) };
				clients.forEach((client) => emit(client, "account", s.account));
			};
			const open = () => ({ step: "open", id: s.claude.link, url: `https://claude.ai/${s.claude.link}`, ...(here && { here: "https://claude.com/here" }) });
			if (data.action === "check" && failsNow("claude")) return json(200, { step: "missing" });
			if (data.action === "install") {
				s.claude.percent = 0;
				return json(200, { step: "installing", percent: 0 });
			}
			if (data.action === "check" && s.claude.percent !== undefined) {
				s.claude.percent += 40;
				if (s.claude.percent < 100) return json(200, { step: "installing", percent: s.claude.percent });
				delete s.claude.percent;
				return json(200, { step: "sign-in" });
			}
			if (data.action === "check" && failsNow("claude-login")) return json(200, { step: "sign-in" });
			if (data.action === "check") return json(200, link ? open() : { step: "ready" });
			if (data.action === "login") {
				show(`attempt-${++s.claude.count}`);
				return later(300, () => json(200, open()));
			}
			if (data.action === "status" && s.claude.ended) return json(200, { step: "sign-in", error: "The sign-in timed out." });
			if (data.action === "status" && !row.connected) return json(200, open());
			if (data.action === "cancel") {
				show();
				return json(200, { step: "sign-in" });
			}
			if (data.action === "finish" && data.id !== link) return json(200, { step: "sign-in", error: "That sign-in ended." });
			if (data.action === "finish" && !data.code.includes("#"))
				return json(200, { ...open(), error: "That isn’t the whole code. Copy all of it, then paste it again." });
			if (data.action === "finish" && data.code !== "good#code") {
				show();
				return json(200, { step: "sign-in", error: "Claude didn’t accept that code. Get a new one." });
			}
			await new Promise((resolve) => setTimeout(resolve, 300));
			connectClaude();
			return json(200, { step: "connected" });
		} else if (name === "sign-in") {
			log.push(`sign-in${data.another ? " with another account" : ""}`);
			const providers = s.account.providers.map((provider) =>
				provider.id === (data.provider ?? "chatgpt")
					? { ...provider, link: "https://example.com/authorize", ...(provider.id === "grok" && { code: "FMCW-9GVF" }) }
					: provider,
			);
			s.account = { ...s.account, providers };
			clients.forEach((client) => emit(client, "account", s.account));
		}
		if (name === "sign-in/finish") {
			if (!data.address.startsWith("http://127.0.0.1:53682/")) return json(400, { error: "Copy the whole address." });
			const providers = s.account.providers.map((provider) => {
				if (provider.id !== (data.provider ?? "chatgpt")) return provider;
				const { link: _, error: __, ...rest } = provider;
				return { ...rest, connected: true };
			});
			s.account = { signedIn: true, providers };
			clients.forEach((client) => emit(client, "account", s.account));
		}
		if (name === "disconnect") {
			if (data.provider === "claude-code") s.agents = planModels();
			const providers = s.account.providers.map((provider) => (!data.provider || provider.id === data.provider ? { ...provider, connected: false } : provider));
			s.account = { signedIn: providers.some((provider) => provider.connected), providers };
			clients.forEach((client) => emit(client, "account", s.account));
		}
		if (name === "connection") {
			await new Promise((resolve) => setTimeout(resolve, 300));
			s.connection = found ?? s.connection;
			clients.forEach((client) => emit(client, "connection", s.connection));
		}
		if (name === "projects") {
			const project = { ...(data as Project), id: data.id || "new-" + n++, revision: data.revision + 1 };
			s.projects = data.id ? s.projects.map((other) => (other.id === project.id ? project : other)) : [project, ...s.projects];
			clients.forEach((client) => emit(client, "projects", null));
			return json(200, project);
		}
		if (name === "decisions") decide(data.job, data.allow);
		if (name === "outcomes") {
			s.prints[data.job]!.finished!.outcome = data.outcome ?? undefined;
			prints();
			return json(200, {});
		}
		if (name === "instructions/result") {
			const guide = s.designs.flatMap((design) => design.instructions ?? []).find(({ id }) => id === data.id)!;
			if (data.result) guide.result = { result: data.result, note: data.note, at: new Date().toISOString() };
			else delete guide.result;
			clients.forEach((client) => emit(client, "designs", null));
			return json(200, guide);
		}
		if (name === "race-offer") {
			const chat = s.chats.find(({ id }) => id === data.chat)!;
			if (chat.ask?.tool !== "offer_race" || chat.ask.task !== data.task) return json(400, { error: "This is no longer waiting for an answer." });
			if (data.accept) {
				const race = id();
				const racers = (data.racers as { provider: string; model: string }[]).map(({ provider, model }, i) => {
					const { name, providerName } = s.agents.models.find((one) => one.provider === provider && one.id === model)!;
					return { provider, model, name, providerName, chat: `9${i}`, state: "designing" as const, draft: null };
				});
				s.races = [{ id: race, chat: chat.id, title: chat.ask.title, startedAt: Date.now() - 60_000, racers }];
				races();
				answered(chat, "The race started.", "They’re off. I’ll say when they are done.", { visual: { kind: "race", id: race } });
			} else answered(chat, "The user tapped Not now. No race started.", "Fine, I’ll design it myself.");
		}
		if (name === "races/stop" || name === "races/pick") {
			const race = s.races.find(({ id }) => id === data.race)!;
			if (name === "races/pick") {
				race.picked = data.racer;
				const chat = s.chats.find(({ id }) => id === race.chat)!;
				chat.entries.push({ id: id(), type: "event", text: `Picked the design of ${race.racers[data.racer]!.name}.`, race: true });
				all();
			}
			for (const racer of race.racers) if (racer.state === "designing") Object.assign(racer, { state: "stopped", endedAt: Date.now() });
			race.endedAt ??= Date.now();
			races();
		}
		if (name === "project-offer") {
			const chat = s.chats.find(({ id }) => id === data.chat)!;
			if (chat.ask?.tool !== "offer_project" || chat.ask.task !== data.task) return json(400, { error: "This is no longer waiting for an answer." });
			if (data.accept) {
				// The agent then saves the project with this chat in it, and keeps a fact of the build there.
				const { name: named, project: existing } = chat.ask as { name: string; project: string };
				const fact = { id: id(), text: "The cube is 60 mm on each side.", source: "You said" };
				const project: Project = s.projects.find((p) => p.id === existing) ?? { id: "cube", revision: 0, name: named, chats: [], designs: [], parts: [] };
				Object.assign(project, { revision: project.revision + 1, chats: [...project.chats, chat.id], notes: [...(project.notes ?? []), fact] });
				s.projects = [project, ...s.projects.filter((p) => p !== project)];
				answered(chat, `The user tapped Create project “${named}”. Nothing is saved yet.`, "Saved the Air Cube project.");
				const [save, note] = [id(), id()];
				chat.entries.push(
					{
						id: id(),
						type: "assistant",
						parts: [
							{ type: "call", id: save, name: "save_project", args: {} },
							{ type: "call", id: note, name: "note_project", args: { project: project.id, text: fact.text, source: fact.source } },
						],
					},
					{
						id: id(),
						type: "result",
						callId: save,
						text: "",
						isError: false,
						pictures: [],
						visual: { kind: "project", id: project.id, revision: project.revision, name: project.name },
					},
					{ id: id(), type: "result", callId: note, text: `Noted in ${project.name}.`, isError: false, pictures: [] },
				);
				all();
				clients.forEach((client) => emit(client, "projects", null));
			} else answered(chat, "The user tapped Not now. Nothing is saved.", "Fine, not for now.");
		}
		if (name === "dimensions" && data.task) {
			const chat = s.chats.find(({ id }) => id === data.chat)!;
			if (chat.ask?.task === data.task)
				answered(
					chat,
					data.skip
						? "The user skipped measurements. Use editable estimates."
						: `Desk thickness ${data.values[0]} mm${data.photoEstimates?.[0] ? " (photo estimate)" : ""}`,
					data.skip
						? "I'll use 25 mm, the usual desk."
						: `I'll make the gap ${(data.values[0] + 0.3).toFixed(1)} mm. Check it on the desk, since it came from a photo.`,
				);
		}
		if (name === "chat-model") {
			const { builtIn } = s.agents;
			const chat = { ...builtIn, ...changePick(s.agents.chat, data.chat ?? {}) };
			const fallback = Object.hasOwn(data, "fallback")
				? data.fallback === null || data.fallback?.model === ""
					? null
					: ({
							provider: data.fallback.provider ?? builtIn.provider,
							model: data.fallback.model,
							effort: data.fallback.effort ?? "low",
						} as typeof builtIn)
				: s.agents.fallback;
			s.agents = { ...s.agents, chat, fallback };
			return json(200, s.agents);
		}
		if (name === "chats/agent") {
			const chat = s.chats.find(({ id }) => id === data.chat)!;
			const agent = changePick(chat.agent ?? {}, data);
			if (Object.keys(agent).length) chat.agent = agent;
			else delete chat.agent;
			all();
		}
		if (name === "chats/rename") {
			s.chats.find(({ id }) => id === data.chat)!.title = data.title;
			all();
		}
		if (name === "chats/move" || name === "chats/delete") {
			if (name === "chats/delete") s.chats = s.chats.filter(({ id }) => id !== data.chat);
			for (const project of s.projects) {
				const joining = name === "chats/move" && project.id === data.project;
				if (project.chats.includes(data.chat) === joining) continue;
				project.chats = joining ? [...project.chats, data.chat] : project.chats.filter((id) => id !== data.chat);
				project.revision++;
			}
			clients.forEach((client) => emit(client, "projects", null));
			all();
		}
		if (name === "chats/archive") {
			s.chats.find(({ id }) => id === data.chat)!.archived = data.archived;
			all();
		}
		if (name === "stop") {
			const chat = s.chats.find(({ id }) => id === data.chat)!;
			for (const timer of chat.timers) clearTimeout(timer);
			chat.timers = [];
			if (chat.draft.length) chat.entries.push({ id: id(), type: "assistant", parts: chat.draft, error: "Stopped" });
			chat.draft = [];
			chat.busy = false;
			all();
		}
		return json(200, {});
	}
	return serveWeb(pathname, request, response, searchParams.has("workspace") ? "simulator" : undefined);
});

export async function open(port = 0): Promise<string> {
	await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
export function close() {
	disconnect();
	server.closeAllConnections();
	server.close();
}
if (import.meta.main) console.log(await open(Number(process.env.PORT ?? 8099)));

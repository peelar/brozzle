// The built web app with a made-up server behind it, so that the browser tests need no model, Bambuddy or printer.
import { createServer, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { extname, join, normalize } from "node:path";
import { Readable } from "node:stream";
import type { Board, Chat, ChatEntry, ChatUpdate, Design, DesignVersion, Events, Print, Progress } from "../../../src/api.ts";

const DIST = join(import.meta.dirname, "../../dist");
const CSP = "default-src 'self'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'";
const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript",
	".css": "text/css",
	".woff2": "font/woff2",
	".svg": "image/svg+xml",
	".json": "application/json",
	".png": "image/png",
};
type Talk = Omit<ChatUpdate, "entries" | "failure" | "progress"> & {
	id: string;
	title: string;
	at: number;
	/** The id of the message that started it. */
	startedBy: string | undefined;
	entries: ChatEntry[];
	failure: string | undefined;
	progress: Progress | undefined;
	timers: NodeJS.Timeout[];
};
type State = {
	chats: Talk[];
	designs: Design[];
	board: Board;
	prints: Record<string, Print>;
};
type Connection = { response: ServerResponse; chat: string | null; sent: Set<string> };

let n = 100;
const id = () => `e${n++}`;
const A = "api/pictures/a",
	B = "api/pictures/b";
const facts = {
	file: "headphone-hook_v3_PLA.gcode.3mf",
	printer: "P1S",
	minutes: 134,
	grams: 38.4,
	filament: "PLA Basic, Jade White",
	layer: "0.2 mm",
	plate: "Textured PEI",
	ignoresFilamentCheck: true,
};
let s: State;
const clients = new Set<Connection>();
let log: string[] = [];
let fails: Record<string, boolean> = {};
let timers: NodeJS.Timeout[] = [];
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
				name: "save_design",
				args: {
					name: "Headphone hook",
					script: "import cadquery as cq\n\ndesk = 25.0\nclearance = 0.3\n".repeat(4),
					parameters: { desk_thickness_mm: 25, clearance_mm: 0.3, wall_mm: 4, hook_depth_mm: 42 },
				},
			},
		],
	},
	{
		id: "h3",
		type: "result",
		callId: "c1",
		text: JSON.stringify({
			design: "headphone-hook",
			version: 3,
			volume_mm3: 31244.18,
			watertight: true,
			bounding_box_mm: [62, 40, 48],
			library_file_id: 81,
			warnings: [],
		}),
		isError: false,
		pictures: [B, A],
	},
	{
		id: "h4",
		type: "assistant",
		parts: [
			{
				type: "text",
				text: 'Version 3 is ready. What changed:\n\n- The lip is **4 mm** thick instead of 3\n- Edges that touch the headband are rounded to `R6`\n- It prints on its side, so *no supports*\n\n| Setting | Value |\n| --- | --- |\n| Layer | 0.2 mm |\n| Walls | 4 |\n| Infill | 25 % gyroid |\n\nMore about [PLA creep](https://example.com/creep). ![external](https://example.com/x.png) <script>alert(1)</script> <img src=x onerror=alert(1)> [bad](javascript:alert(1))\n\n```python\nhook = cq.Workplane("XY").box(62, 40, 4).edges("|Z").fillet(6).translate((0, 0, desk_thickness / 2))\n```',
			},
		],
	},
	{ id: "h5", type: "event", text: "Cable clip finished printing." },
	{ id: "h6", type: "topic" },
	{ id: "h7", type: "user", text: "Slice it for PLA and queue it.", files: [], pictures: [] },
	{
		id: "h8",
		type: "assistant",
		parts: [
			{ type: "call", id: "c2", name: "slice_model", args: { file_id: 81, filament: "PLA Basic" } },
			{ type: "call", id: "c3", name: "slice_model", args: { file_id: 81, filament: "Bambu PLA Basic @BBL P1S", process: "0.20mm Standard @BBL X1C" } },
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
			print_time_seconds: 8040,
			filament_used_g: 38.4,
			layers: Array.from({ length: 30 }, (_, i) => ({ z: +(i * 0.2).toFixed(1), seconds: 40 + i })),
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
	source: `api/designs/${slug}/${number}/source.py`,
	libraryFileId: 60 + number,
});
const designs = (): Design[] => [
	{
		id: "headphone-hook",
		name: "Headphone hook",
		kind: "one-off",
		versions: [
			version(3, "Thicker lip and rounded edges where the headband sits.", 0.1, [62, 40, 48], [B, A, B, A, B], "hh"),
			version(2, "Wider opening for the 25 mm desk, 0.3 mm clearance.", 0.5, [62, 40, 44], [A, B], "hh"),
			version(1, "First shape.", 1, [60, 38, 40], [B], "hh"),
		],
	},
	{
		id: "spool-dryer-foot",
		name: "Spool dryer foot with a rather long name",
		kind: "product",
		versions: [version(2, "Grip ribs under the foot.", 2, [80.5, 80.5, 12], [A, B, A], "sd"), version(1, "First shape.", 3, [80, 80, 10], [B], "sd")],
	},
	{ id: "cable-clip", name: "Cable clip", kind: "one-off", versions: [version(1, "First shape.", 5, [18, 12, 9], [B, A], "cc")] },
	{
		id: "shelf-bracket",
		name: "Shelf bracket",
		kind: "product",
		versions: [version(4, "Second screw hole.", 8, [90, 60, 45], [A, B], "sb"), version(1, "First shape.", 12, [90, 60, 40], [B], "sb")],
	},
];
const board = (): Board => ({
	planned: [
		{
			id: "queue-21",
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
			id: "archive-9",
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
const talk = (id: string, title: string, entries: ChatEntry[] = [], daysAgo = 0): Talk => ({
	id,
	title,
	at: Date.now() - daysAgo * day,
	startedBy: undefined,
	entries,
	draft: [],
	busy: false,
	progress: undefined,
	failure: undefined,
	queued: [],
	timers: [],
});
function reset(empty = false) {
	for (const timer of timers) clearTimeout(timer);
	timers = [];
	for (const { timers } of s?.chats ?? []) for (const timer of timers) clearTimeout(timer);
	fails = {};
	log = [];
	s = {
		chats: empty
			? []
			: [
					talk("7", "I want a hook for my headphones that slides over the edge of a 25 mm desk. No screws.", history()),
					talk("5", "Drawer dividers for the workshop", [{ id: "g1", type: "user", text: "Drawer dividers for the workshop", files: [], pictures: [] }], 1),
					talk("3", "What is the printer doing?", [{ id: "f1", type: "user", text: "What is the printer doing?", files: [], pictures: [] }], 4),
				],
		designs: empty ? [] : designs(),
		board: empty ? { planned: [], printing: [], done: [] } : board(),
		prints: empty ? {} : { 41: { chat: "7", queueItemId: 21, facts, status: "awaiting_approval", note: "Waiting for your approval", progress: null } },
	};
	disconnect();
}
function disconnect() {
	for (const { response } of clients) response.end();
	clients.clear();
}
reset();

const emit = <K extends keyof Events>({ response }: Connection, type: K, data: Events[K]) =>
	response.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
function update(client: Connection) {
	const chat = s.chats.find(({ id }) => id === client.chat);
	if (client.chat === null) return;
	if (!chat) return emit(client, "chat", null);
	const entries = chat.entries.filter(({ id }) => !client.sent.has(id));
	for (const { id } of entries) client.sent.add(id);
	const { draft, busy, progress, failure, queued } = chat;
	emit(client, "chat", { entries, draft, busy, ...(progress && { progress }), ...(failure && { failure }), queued });
}
const list = (): Chat[] => s.chats.map(({ id, title, at, busy }) => ({ id, title, at, busy })).sort((a, b) => b.at - a.at);
const all = () =>
	clients.forEach((client) => {
		update(client);
		emit(client, "chats", list());
	});
const prints = () => clients.forEach((client) => emit(client, "prints", s.prints));
const later = (ms: number, f: () => void, on = timers) => void on.push(setTimeout(f, ms));
function answer(chat: Talk, text: string) {
	const soon = (ms: number, f: () => void) => later(ms, f, chat.timers);
	chat.busy = true;
	chat.failure = undefined;
	all();
	const words =
		`Right. The hook **clears** the desk by 0.3 mm on each side, so it should slide on without sanding.\n\n1. Print it on its side\n2. Let the plate cool before you pull it off\n3. Try it on the desk\n\nIf it wobbles, I'll take 0.1 mm off the clearance and cut version 4.`.split(
			" ",
		);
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
const set = (job: string, change: Partial<Print>) => {
	Object.assign(s.prints[job]!, change);
	prints();
};
function decide(job: string, allow: boolean) {
	const end = (note: string, text: string) => {
		set(job, { status: "done", note });
		s.chats.find(({ id }) => id === s.prints[job]!.chat)!.entries.push({ id: id(), type: "event", text });
		all();
	};
	if (!allow) return later(300, () => end("Declined", "You turned down headphone-hook. It stays in the queue."));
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

	/** What `/fake/` calls are about: the chat named, or the newest. */
	const chat = s.chats.find(({ id }) => id === searchParams.get("chat")) ?? s.chats[0];

	switch (pathname) {
		case "/fake/reset":
			reset(searchParams.has("empty"));
			return json(200, {});
		case "/fake/drop":
			disconnect();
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
		/** `/fake/design?step=x&picture=a` shows a design at work, and `?done` ends it. */
		case "/fake/design": {
			if (!chat!.progress) {
				chat!.busy = true;
				chat!.progress = { callId: "d1", step: null, picture: null };
				chat!.entries.push({
					id: id(),
					type: "assistant",
					parts: [{ type: "call", id: "d1", name: "design", args: { task: "A hook for headphones, 25 mm desk edge, one-off.", follow_up: false } }],
				});
			}
			const picture = searchParams.get("picture");
			chat!.progress = { callId: "d1", step: searchParams.get("step"), picture: picture && `api/pictures/${picture}` };
			if (searchParams.has("done")) {
				chat!.progress = undefined;
				chat!.busy = false;
				chat!.entries.push({ id: id(), type: "result", callId: "d1", text: "The hook is 62 x 40 x 48 mm and prints on its side.", isError: false, pictures: [B] });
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
			emit(client, "account", { signedIn: true });
			update(client);
			emit(client, "prints", s.prints);
			emit(client, "chats", list());
			return;
		}
		case "/api/designs":
			return json(200, s.designs);
		case "/api/board":
			return fails.board ? json(500, { error: "No board" }) : json(200, s.board);
	}
	if (pathname.startsWith("/api/pictures/"))
		return void response
			.writeHead(200, { "Content-Type": "image/jpeg" })
			.end(await readFile(join(import.meta.dirname, "fixtures", `${pathname.endsWith("a") ? "a" : "b"}.jpg`)));
	if (pathname.startsWith("/api/designs/"))
		return void response
			.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${pathname.split("/").pop()}"` })
			.end("solid x\nendsolid x");
	if (request.method === "POST") {
		const body = new Response(Readable.toWeb(request) as ReadableStream, { headers: { "Content-Type": request.headers["content-type"] ?? "" } });
		const name = pathname.slice("/api/".length);
		const form = name === "messages" ? await body.formData() : undefined;
		const data = form ? undefined : ((await body.json()) as any);
		if (form) log.push(`id ${form.get("id")}`);
		if (failsNow(name)) return json(500, { error: "Bambuddy is restarting. Try again in a moment." });
		if (form) {
			const text = String(form.get("text"));
			const files = form.getAll("files") as File[];
			const startedBy = String(form.get("id"));
			let chat = s.chats.find(({ id, ...chat }) => (form.has("chat") ? id === form.get("chat") : chat.startedBy === startedBy));
			if (!chat) s.chats.push((chat = { ...talk(String(n++), text || files.map((file) => file.name).join(", ")), startedBy }));
			chat.at = Date.now();
			chat.entries.push({
				id: id(),
				type: "user",
				text,
				files: files.map((file) => file.name),
				pictures: files.some((file) => file.type.startsWith("image/")) ? [A] : [],
			});
			answer(chat, text);
			return json(200, { chat: chat.id });
		}
		if (name === "decisions") decide(data.job, data.allow);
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
	const file = normalize(join(DIST, pathname === "/" ? "index.html" : pathname));
	const body = await readFile(file).catch(() => undefined);
	response
		.writeHead(200, { "Content-Type": MIME[body ? extname(file) : ".html"] ?? "application/octet-stream", "Content-Security-Policy": CSP })
		.end(body ?? (await readFile(join(DIST, "index.html"))));
});

/** Listens and answers with its address. */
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

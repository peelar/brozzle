import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { type ConversationId, ConversationIdle, type ConversationView, type ConversationWatch, type EntryRecord, type InputSubmissionDraft } from "@earendil-works/pi-durable";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { imageLimits } from "@earendil-works/pi-durable/tools";
import { createAccount } from "./account.ts";
import { checkConnection, context, getConnection, onConnectionChanged, openStudio } from "./agent.ts";
import type { AssistantPart, ChatEntry, ChatUpdate, DecisionRequest, DraftRequest, Events, Health, Progress, RebuildRequest, SaveRequest } from "./api.ts";
import { download, picture, upload } from "./bambuddy.ts";
import { board } from "./board.ts";
import { design, type DesignDetails } from "./designer.ts";
import { DESIGNS, listDesigns, onDesignsChanged, rebuild, saveFromBrowser, Stale } from "./designs.ts";
import { changeDraft, draftFile, getDraft, onDraftChanged, takeNews, UPLOADS } from "./draft.ts";
import { images } from "./images.ts";
import { Refused } from "./portable.ts";
import { Decision, DECISION_KEY, hasPrinter, PrintsDoc } from "./print-job.ts";
import { getSlices, onSlicesChanged } from "./slices.ts";
import { FOREVER, sendFile, serveWeb } from "./web.ts";

const PORT = Number(process.env.PORT ?? 8080);
/** Where the page is served. Nothing else may post here, since a post can start a print. */
const ORIGIN = process.env.ORIGIN ?? `http://localhost:${PORT}`;
const MAX_BODY = 100 * 1024 * 1024;

const { harness, root, models } = await openStudio();
const account = createAccount(models);
await account.check();
harness.closed.then((end) => {
	console.error("The agent stopped:", end);
	process.exit(end.kind === "failed" ? 1 : 0);
});
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => void harness.close(context));

const isRunning = (docs: object) => (docs as { "pi.live"?: { run?: unknown } })["pi.live"]?.run !== undefined;
const latest = await root.watch(context, { min: 1, max: 1 });
let isBusy = isRunning(latest.value.docs);
latest.start(async (call) => {
	if (call.kind === "value") isBusy = isRunning(call.value.docs);
});

type MessageData = { text: string; files: string[] };
type Content = readonly { type: string; text?: string; id?: string; name?: string; arguments?: unknown }[];

function assistantParts(content: Content): AssistantPart[] {
	return content.flatMap((part): AssistantPart[] => {
		if (part.type === "text") return [{ type: "text", text: part.text ?? "" }];
		if (part.type === "toolCall") return [{ type: "call", id: part.id!, name: part.name!, args: part.arguments }];
		return [];
	});
}

/** A transcript entry as the page shows it, or nothing for bookkeeping. Pictures are loaded separately. */
function chatEntry(entry: EntryRecord): ChatEntry | undefined {
	const { kind } = entry;
	const id = String(entry.id);
	const message = entry.model?.[0];
	const pictures = Array.isArray(message?.content)
		? message.content.flatMap((part, index) => (part.type === "image" ? [`api/images/${id}/${index}`] : []))
		: [];
	if (kind === "studio.message") return { id, type: "user", ...(entry.data as MessageData), pictures };
	if (kind === "studio.event") return { id, type: "event", text: (entry.data as { text: string }).text };
	if (kind === "pi.reset") return { id, type: "topic" };
	if (message?.role === "assistant") {
		return { id, type: "assistant", parts: assistantParts(message.content), ...(message.errorMessage ? { error: message.errorMessage } : {}) };
	}
	if (message?.role === "toolResult") {
		const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
		const saved = message.toolName === design.name ? (message.details as DesignDetails | undefined)?.saved : undefined;
		return { id, type: "result", callId: message.toolCallId, text, isError: message.isError, pictures, ...(saved ? { saved } : {}) };
	}
	return undefined;
}

type Live = {
	run?: unknown;
	generation?: { message?: { content: Content } };
	tools?: { callId: string; name: string; status: string; details?: unknown }[];
	runFailure?: { reason: string; detail?: string };
};
const liveOf = (docs: ConversationView["docs"]) => docs["pi.live"] as unknown as Live | undefined;

/** The design being made now, in a conversation of its own. */
function designing(docs: ConversationView["docs"]): { callId: string; id: ConversationId } | undefined {
	const call = liveOf(docs)?.tools?.find(({ name, status, details }) => name === design.name && status !== "done" && details);
	return call && { callId: call.callId, id: (call.details as DesignDetails).conversationId };
}

function progressOf(callId: string, { conversation, entries, docs }: ConversationView): Progress {
	const live = liveOf(docs);
	const drafted = assistantParts(live?.generation?.message?.content ?? []).findLast((part) => part.type === "call");
	// Ids ascend over all conversations. Older entries belong to the design this one goes on from.
	const pictures = entries.filter(({ id }) => id > conversation.id).flatMap((entry) => {
		const shown = chatEntry(entry);
		return shown?.type === "result" ? shown.pictures : [];
	});
	return { callId, step: drafted?.name ?? live?.tools?.find(({ status }) => status !== "done")?.name ?? null, picture: pictures.at(-1) ?? null };
}

async function events(request: IncomingMessage, response: ServerResponse): Promise<void> {
	response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
	const send = <Name extends keyof Events>(name: Name, data: Events[Name]) => response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
	const view = await root.watch(context, { min: 300, max: 600 });
	const prints = (await harness.watchDoc(PrintsDoc, root.id, context))!;
	const stopDesigns = onDesignsChanged(() => send("designs", null));
	const stopAccount = account.onChange(() => send("account", account.get()));
	const stopConnection = onConnectionChanged(() => send("connection", getConnection()));
	const stopDraft = onDraftChanged(() => send("draft", getDraft()));
	const stopSlices = onSlicesChanged(() => send("slices", getSlices()));
	let progress: Progress | undefined;
	let closed = false;
	let followed: { id: ConversationId; watch: Promise<ConversationWatch | undefined> } | undefined;
	const follow = (call: ReturnType<typeof designing>) => {
		if (call?.id === followed?.id) return;
		void followed?.watch.then((watch) => watch?.stop());
		followed = undefined;
		progress = undefined;
		if (!call || closed) return;
		const { callId, id } = call;
		const watch = harness.conversation(id, context).then((conversation) => conversation?.watch(context));
		followed = { id, watch };
		void watch.then((watch) => {
			if (!watch) return;
			const show = (value: ConversationView) => {
				const next = progressOf(callId, value);
				if (followed?.id !== id || isDeepStrictEqual(next, progress)) return;
				progress = next;
				sendChat(view.value);
			};
			show(watch.value);
			watch.start(async (call) => {
				if (call.kind === "value") show(call.value);
			});
		});
	};
	const ping = setInterval(() => response.write(":\n\n"), 20_000);
	request.on("close", () => {
		closed = true;
		clearInterval(ping);
		stopDesigns();
		stopAccount();
		stopConnection();
		stopDraft();
		stopSlices();
		void view.stop();
		follow(undefined);
		void prints.stop();
	});

	await account.check();
	send("account", account.get());
	send("connection", getConnection());
	send("draft", getDraft());
	send("slices", getSlices());

	const sent = new Set<string>();
	const sendChat = ({ entries, docs }: typeof view.value) => {
		const added = entries.filter(({ id }) => !sent.has(String(id)));
		for (const { id } of added) sent.add(String(id));
		const live = liveOf(docs);
		const inbox = docs["pi.inbox"] as unknown as { items: { entry?: { kind?: string; data?: MessageData } }[] } | undefined;
		const failure = live?.runFailure && live.runFailure.reason !== "aborted" ? (live.runFailure.detail ?? live.runFailure.reason) : undefined;
		// The sign-in may be what failed.
		if (failure) void account.check();
		const update: ChatUpdate = {
			entries: added.flatMap((entry) => chatEntry(entry) ?? []),
			draft: assistantParts(live?.generation?.message?.content ?? []),
			busy: live?.run !== undefined,
			...(progress ? { progress } : {}),
			...(failure ? { failure } : {}),
			queued: inbox?.items.flatMap(({ entry }) => (entry?.kind === "studio.message" ? [entry.data!] : [])) ?? [],
		};
		send("chat", update);
	};
	const show = (value: ConversationView) => {
		follow(designing(value.docs));
		sendChat(value);
	};
	show(view.value);
	view.start(async (call) => {
		if (call.kind === "value") show(call.value);
	});
	send("prints", prints.value?.prints ?? {});
	prints.start(async (call) => {
		if (call.kind === "value") send("prints", call.value.prints);
	});
}

async function message(form: FormData): Promise<void> {
	const requestId = String(form.get("id"));
	const text = String(form.get("text") ?? "").trim();
	const { model } = await root.agent(context);
	const limits = imageLimits(model && models.getModel(model.provider, model.modelId));
	const notes: string[] = [];
	const files: string[] = [];
	const pictures = [];
	for (const file of form.getAll("files")) {
		if (typeof file === "string") continue;
		files.push(file.name);
		if (file.type.startsWith("image/")) {
			const fitted = await fitImage(new Uint8Array(await file.arrayBuffer()), file.type, limits, images);
			if (fitted.kind === "fitted") pictures.push(fitted.image);
			else notes.push(fitted.note);
			continue;
		}
		const extension = extname(file.name).toLowerCase();
		if (![".stl", ".step", ".stp", ".3mf"].includes(extension)) throw new BadRequest(`${file.name}: attach STL, STEP, 3MF or pictures`);
		const path = join(UPLOADS, `${randomUUID()}${extension}`);
		await mkdir(UPLOADS, { recursive: true });
		await writeFile(path, new Uint8Array(await file.arrayBuffer()));
		const library = hasPrinter() ? `library file ${(await upload(file)).id} for slicing, ` : "";
		notes.push(`Attached model ${JSON.stringify(file.name)}: ${library}${path} for changing it.`);
	}
	if (!text && !notes.length && !pictures.length) throw new BadRequest("Write something or attach a file");
	const content = [text, ...notes, await takeNews()].filter(Boolean).join("\n\n");
	const input: InputSubmissionDraft = {
		type: "input",
		requestId,
		content: [{ type: "text", text: content || "See the picture." }, ...pictures],
		entry: { kind: "studio.message", data: { text, files } },
		whenBusy: "steer",
	};
	await root.submit(input, context);

	// The agent reads it only once the design is done, so the design hears it too.
	const view = await root.watch(context, { min: 1 });
	const call = designing(view.value.docs);
	await view.stop();
	const conversation = call && (await harness.conversation(call.id, context));
	await conversation?.submit({ ...input, whenIdle: "reject" }, context).catch((error) => {
		if (!(error instanceof ConversationIdle)) throw error;
	});
}

async function decide({ job, allow }: DecisionRequest): Promise<void> {
	const { prints } = (await harness.snapshot(PrintsDoc, root.id, context))!;
	if (!prints[job] || typeof allow !== "boolean") throw new BadRequest("There is no such print");
	// Only the first answer counts. A second one is "duplicate" or "closed" and changes nothing.
	await harness.signal(job as never, Decision, DECISION_KEY, { allow, at: Date.now() }, context);
}

async function chatPicture(entryId: number, index: number) {
	const entry = await root.commit((tx) => tx.entry(entryId as never), context);
	const content = entry?.model?.[0]?.content;
	const part = Array.isArray(content) ? content[index] : undefined;
	return part?.type === "image" ? { data: Buffer.from(part.data, "base64"), mimeType: part.mimeType } : undefined;
}

/** The G-code in a sliced file. */
const gcode = async (id: number) => Buffer.from(await download(`/library/files/${id}/gcode`));

class BadRequest extends Error {}

const json = (response: ServerResponse, status: number, body: unknown) =>
	void response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));

async function get(pathname: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
	if (pathname === "/api/events") return events(request, response);
	if (pathname === "/api/designs") return json(response, 200, await listDesigns());
	if (pathname === "/api/board") return json(response, 200, await board(await listDesigns()));
	if (pathname === "/api/health") return json(response, 200, { signedIn: account.get().signedIn } satisfies Health);

	const [, entry, index] = /^\/api\/images\/(\d+)\/(\d+)$/.exec(pathname) ?? [];
	const [, source, id] = /^\/api\/thumbnails\/(library|archive)\/(\d+)$/.exec(pathname) ?? [];
	const found = entry
		? await chatPicture(Number(entry), Number(index))
		: source
			? await picture(source === "library" ? `/library/files/${id}/thumbnail` : `/archives/${id}/thumbnail`)
			: undefined;
	if (found) return void response.writeHead(200, { "Content-Type": found.mimeType, "Cache-Control": FOREVER }).end(found.data);

	const [, design] = /^\/api\/designs\/([a-z0-9-]+\/v\d+\/(?:[a-z]+\.png|model\.(?:stl|sc)))$/.exec(pathname) ?? [];
	const [, revision, draft] = /^\/api\/draft\/(\d+)\/(model\.(?:stl|json))$/.exec(pathname) ?? [];
	const exported = draft && (await draftFile(Number(revision), draft));
	if (exported) return sendFile(response, draft, exported, FOREVER);
	const [, sliced] = /^\/api\/gcode\/(\d+)$/.exec(pathname) ?? [];
	// Only what was sliced here, not the rest of the library.
	const slice = sliced && getSlices().find(({ libraryFileId }) => libraryFileId === Number(sliced));
	if (slice) return sendFile(response, `${slice.file.replace(/(?:\.gcode)?\.\w+$/, "")}.gcode`, await gcode(Number(sliced)), FOREVER);
	if (design) return sendFile(response, design, await readFile(join(DESIGNS, design)), FOREVER);
	if (pathname.startsWith("/api/")) return json(response, 404, { error: "Not found" });

	return serveWeb(pathname, request, response);
}

/** Answers with what the browser gets back, if anything. */
async function post(pathname: string, request: IncomingMessage): Promise<unknown> {
	const body = new Response(Readable.toWeb(request) as ReadableStream, { headers: { "Content-Type": request.headers["content-type"] ?? "" } });
	switch (pathname) {
		case "/api/messages":
			return message(await body.formData());
		case "/api/decisions":
			return decide((await body.json()) as DecisionRequest);
		case "/api/draft":
			if (isBusy) throw new BadRequest("The agent is changing this design. Wait for it, or stop it.");
			return changeDraft((await body.json()) as DraftRequest);
		case "/api/designs":
			return saveFromBrowser((await body.json()) as SaveRequest);
		case "/api/cad":
			return rebuild((await body.json()) as RebuildRequest);
		case "/api/stop":
			return root.abort(context).then(() => undefined);
		case "/api/sign-in":
			return account.signIn();
		case "/api/connection":
			return checkConnection();
		case "/api/new-topic":
			return root.reset(undefined, context).then(() => undefined);
		default:
			throw new BadRequest("Not found");
	}
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
	const { pathname } = new URL(request.url ?? "/", ORIGIN);
	if (request.method === "GET") return get(pathname, request, response);
	if (request.method !== "POST") return json(response, 405, { error: "Not allowed" });
	if (request.headers.origin !== ORIGIN) return json(response, 403, { error: `Open the studio at ${ORIGIN}` });
	if (Number(request.headers["content-length"] ?? Infinity) > MAX_BODY) return json(response, 413, { error: "The files are larger than 100 MB" });
	return json(response, 200, (await post(pathname, request)) ?? {});
}

createServer((request, response) => {
	handle(request, response).catch((error) => {
		if (response.headersSent) return void response.end();
		const status = error instanceof Stale ? 409 : error instanceof BadRequest || error instanceof Refused ? 400 : 500;
		if (status === 500) console.error(error);
		json(response, status, { error: error instanceof Error ? error.message : String(error) });
	});
}).listen(PORT, process.env.HOST ?? "127.0.0.1", () => console.log(`Listening on ${ORIGIN}`));

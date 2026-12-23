// The studio with a scripted model, driven by messages from its parent process, so that a test can kill it.
import { readFileSync } from "node:fs";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai/utils/transcript";
import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { checkConnection, context, openStudio } from "../src/agent.ts";
import { board } from "../src/board.ts";
import { ChatsDoc, listChats, NAMING } from "../src/chats.ts";
import { listDesigns } from "../src/designs.ts";
import type { Draft } from "../src/api.ts";
import { changeDraft, draftStep, getDraft, onDraftChanged } from "../src/draft.ts";
import { queueReprint } from "../src/direct-queue.ts";
import { requestQueueReview } from "../src/external.ts";
import { addFile } from "../src/library.ts";
import { changeMemories, MemoriesDoc } from "../src/memories.ts";
import { recordHistoryOutcome, recordOutcome } from "../src/outcomes.ts";
import { cancelScheduledPause, resumePlanned } from "../src/pauses.ts";
import { Decision, DECISION_KEY, PrintsDoc } from "../src/print-job.ts";
import { photo } from "../src/printers.ts";
import { followPrinters } from "../src/notices.ts";
import { addDevice, removeDevices } from "../src/push.ts";
import { dismiss, isWatching, openAlerts, pause, setWatching } from "../src/alerts.ts";
import { askModel, WATCHER_PROMPT, watchPrints } from "../src/watcher.ts";

type Messages = readonly { role: string; content: unknown; isError?: boolean }[];
const AGENT = "gpt-6.2-sol";
const DESIGNER = "gpt-6.3-astra";

const call = (name: string, args: object) => fauxAssistantMessage(fauxToolCall(name, args as never), { stopReason: "toolUse" });

/** "use a_tool {...}" calls a tool. "print 7" asks for a print, "design a hook" for a design, and "more: ..." for a design that goes on from the last one. */
function agent(messages: Messages) {
	const last = messages.findLast(({ role }) => role === "user" || role === "toolResult");
	const said = last?.role === "user" ? JSON.stringify(last.content) : "";
	const [content] = (last?.role === "user" && Array.isArray(last.content) ? last.content : []) as { text?: string }[];
	const [, tool, args] = /^use (\w+) (.*)$/s.exec((typeof last?.content === "string" ? last.content : content?.text) ?? "") ?? [];
	if (last?.role === "user" && tool) return call(tool, JSON.parse(args!));
	const [, id] = /print (\d+)/.exec(said) ?? [];
	if (id) return call("request_print", { queue_item_id: Number(id) });
	const [, more, task] = /(more: )?(design [\w ]+)/.exec(said) ?? [];
	return task ? call("design", { task, follow_up: more !== undefined }) : fauxAssistantMessage("Done.");
}

/** "design copy" saves what is open already. "design box 20" saves a 20 mm box in as many steps as it takes. "design tower" sends three boxes and a sketch at once, then changes the first one's size. Anything else uses one tool, then takes its time, and says how many tasks it knows of. */
async function designer(messages: Messages) {
	// The chat's earlier messages come along, so this one goes first.
	if (/design copy/.test(JSON.stringify(messages))) {
		return messages.some(({ role }) => role === "toolResult")
			? fauxAssistantMessage("Saved.")
			: call("save_version", { name: "Copy", kind: "one-off", note: "As it was." });
	}
	const [, box] = /design box (\d+)/.exec(JSON.stringify(messages)) ?? [];
	if (box) {
		const steps = [
			call("new_design", { name: `Box ${box}` }),
			call("call_command", { id: "solid.box", params: { length: Number(box), width: Number(box), height: 5 } }),
			call("save_version", { name: "Box", kind: "one-off", note: "A box." }),
		];
		await new Promise((resolve) => setTimeout(resolve, 300));
		return steps[messages.filter(({ role, isError }) => role === "toolResult" && !isError).length] ?? fauxAssistantMessage("Saved.");
	}
	if (/design tower/.test(JSON.stringify(messages))) {
		const box = (z: number, operation?: string) => ({
			command: "solid.box",
			params: { corner: [0, 0, z], length: z ? 10 : "base", width: 10, height: 5, ...(operation && { operation }) },
		});
		const steps = [
			call("new_design", { name: "Tower" }),
			call("batch", {
				commands: [
					{ command: "parameters.change", params: { name: "base", value: "20 mm" } },
					box(0),
					box(5, "join"),
					{ command: "sketch.create", params: { plane: "XY" } },
					box(10, "join"),
				],
			}),
			call("call_command", { id: "parameters.change", params: { name: "base", value: "30 mm" } }),
		];
		return steps[messages.filter(({ role }) => role === "toolResult").length] ?? fauxAssistantMessage("Built.");
	}
	const tasks = messages.filter(({ role, content }) => role === "user" && /design /.test(JSON.stringify(content)));
	if (messages.at(-1)?.role === "user") return call("list_designs", {});
	await new Promise((resolve) => setTimeout(resolve, 1000));
	return fauxAssistantMessage(`Task ${tasks.length} is done. ${JSON.stringify(tasks.at(-1)?.content)}`);
}

/** Names a chat "Named <its first word>". "flaky" gets no name the first time, and "unnamed" never does. */
let flaky = false;
async function namer(messages: Messages) {
	const said = JSON.stringify(messages.findLast(({ role }) => role === "user")?.content);
	if (process.env.NAMING === "hang") await new Promise(() => {});
	if (/unnamed/.test(said) || (/flaky/.test(said) && !flaky && (flaky = true))) return fauxAssistantMessage([], { stopReason: "length" });
	return fauxAssistantMessage(`"**Named** ${/first_message\W+(\w+)/.exec(said)?.[1]}."`);
}

const prompts: Record<string, string> = {};
/** The model of each turn of the designer, oldest first. */
const designedWith: string[] = [];
const faux = fauxProvider({ provider: "openai", models: [{ id: AGENT }, { id: DESIGNER }] });
/** How many pictures the print watcher asked the model about. */
let looks = 0;
/** The watcher's model sees what a test camera frame says it shows, in its JPEG comment. */
function watcher(messages: Messages) {
	looks++;
	const [, picture] = messages.findLast(({ role }) => role === "user")!.content as [unknown, { data: string }];
	const spaghetti = Buffer.from(picture.data, "base64").includes("brozzle test frame: spaghetti");
	return fauxAssistantMessage(
		JSON.stringify(
			spaghetti ? { problem: "spaghetti", sure: true, why: "Loose strands of filament hang from the nozzle." } : { problem: "none", sure: true, why: "" },
		),
	);
}
faux.setResponses(
	Array.from({ length: 2000 }, () => ({ messages }: { messages: Messages }, _options: unknown, _state: unknown, model: { id: string }) => {
		const prompt = getCurrentSystemPrompt(messages);
		if (prompt === WATCHER_PROMPT) return watcher(messages);
		if (prompt === NAMING) return namer(messages);
		const designing = prompt.includes("You design parts");
		prompts[designing ? "designer" : "agent"] = prompt;
		if (designing) designedWith.push(model.id);
		return designing ? designer(messages) : agent(messages);
	}) as never,
);
const models = createModels();
models.setProvider(faux.provider);
const { harness, chats } = await openStudio(models);
followPrinters();
watchPrints(
	askModel(models, async () => models.getModel("openai", AGENT)),
	() => isWatching() && process.env.MODEL !== "none",
);

/** What a page that watches would have heard of each chat's open design, with the sizes of the shapes on the way. */
const told: { chat: string; draft: Draft; shapes: number[] }[] = [];
onDraftChanged(
	(chat, draft) =>
		void told.push({ chat, draft, shapes: Array.from({ length: draft.steps ?? 0 }, (_, i) => draftStep(chat, draft.revision, i + 1)?.length ?? 0) }),
);

/** Chats are called by name. The name stands for the first message, so a name finds its chat again, also after a crash. */
const open = (name = "first", external = false) => chats.start(name, name, external);

process.on("message", async ({ id, name, args }: { id: number; name: string; args: any }) => {
	const chat = await open(args.chat, args.external);
	const say = (text: string) =>
		chats.send(
			chat,
			{
				type: "input",
				content: args.picture
					? [
							{ type: "text", text },
							{ type: "image", data: args.picture, mimeType: "image/png" },
						]
					: text,
				entry: { kind: "studio.message", data: { text: args.userText ?? text, files: args.files ?? [] } },
				whenBusy: "steer",
			},
			args.zone,
		);
	const read = async () => (await chat.entries({}, 200, undefined, context)).items;
	const commands: Record<string, () => Promise<unknown>> = {
		say: async () => (await (await harness.submission(await say(args.text), context))!.wait(context)).status,
		begin: async () => {
			await say(args.text);
		},
		stop: () => chat.abort(context),
		idle: () => chat.waitForIdle(context),
		reset: () => chat.reset(undefined, context),
		chat: async () => String(chat.id),
		archive: () => chats.archive(chat, true),
		chats: async () => listChats((await harness.snapshot(ChatsDoc, context))!.chats, (await harness.watchTaskGraph(context)).value),
		/** Makes the chats and prints as they were before the studio kept track of which have a name, with `titles` for some, and codes. */
		age: () =>
			harness.commit(async (tx) => {
				const doc = await tx.doc(ChatsDoc);
				delete doc.namedOld;
				for (const [id, chat] of Object.entries(doc.chats)) {
					delete chat.naming;
					chat.title = args.titles?.[id] ?? chat.title;
				}
				for (const print of Object.values((await tx.doc(PrintsDoc)).prints)) delete print.code;
			}, context),
		prompts: async () => prompts,
		designedWith: async () => designedWith,
		/** Saves models as Settings does. */
		choose: () => chats.configure(args),
		memories: async () => {
			if (args.action) await harness.commit(async (tx) => changeMemories(await tx.doc(MemoriesDoc), args), context);
			return harness.snapshot(MemoriesDoc, context);
		},
		prints: async () => (await harness.snapshot(PrintsDoc, context))?.prints,
		outcome: () => harness.commit((tx) => recordOutcome(tx, args), context).catch((error: Error) => error.message),
		review: () => requestQueueReview(args, chats, harness).catch((error: Error) => ({ error: error.message })),
		/** As the Reprint button of a print in Done does. */
		reprint: async () => {
			try {
				return await requestQueueReview({ queueItemId: queueReprint(args) }, chats, harness);
			} catch (error) {
				return { error: (error as Error).message };
			}
		},
		board: async () => board(await listDesigns()),
		historyOutcome: async () => {
			try {
				return recordHistoryOutcome(args);
			} catch (error) {
				return (error as Error).message;
			}
		},
		decide: () => harness.signal(args.job, Decision, DECISION_KEY, { allow: args.allow, at: Date.now() }, context),
		events: async () => (await read()).filter(({ kind }) => kind === "studio.event").map(({ data }) => (data as { text: string }).text),
		/** What the agent was told with each event, which may be more than the person is shown. */
		heard: async () => (await read()).filter(({ kind }) => kind === "studio.event").map(({ model }) => JSON.stringify(model?.[0]?.content)),
		/** How each design call ended, oldest first. */
		results: async () =>
			(await read()).toReversed().flatMap(({ model }) => {
				const message = model?.[0];
				return message?.role === "toolResult" && message.toolName === "design" ? [{ text: JSON.stringify(message.content), isError: message.isError }] : [];
			}),
		tools: async () => {
			await checkConnection();
			return (await chat.agent(context)).tools.map(({ name }) => name);
		},
		designs: () => chat.commit(async (tx) => (await tx.scanConversations({ ownerConversationId: chat.id }, 100)).items.map(({ id }) => id), context),
		use: async () => {
			const direct = (await chat.agent(context)).tools.some(({ name }) => name === args.tool);
			const input = JSON.stringify(args.args ?? {});
			const request = direct ? `use ${args.tool} ${input}` : `use execute ${JSON.stringify({ code: `return await studio.${args.tool}(${input})` })}`;
			await (await harness.submission(await say(request), context))!.wait(context);
			const result = (await read()).find(({ model }) => model?.[0]?.role === "toolResult")?.model?.[0] as { content: { text?: string }[]; isError: boolean };
			const pictures = result.content.filter((part) => "data" in part);
			return { text: result.content.map(({ text }) => text ?? "").join("\n"), isError: result.isError, ...(pictures.length && { pictures }) };
		},
		/** What the Printing page shows, and its buttons for a planned pause. */
		cancelPause: () => (async () => cancelScheduledPause(args))().catch((error: Error) => ({ error: error.message })),
		resume: () => resumePlanned(args).catch((error: Error) => ({ error: error.message })),
		/** Puts a file into the studio's own library, print-ready when it has facts. */
		file: async () => addFile(args.name, args.path ? readFileSync(args.path) : Buffer.from(args.data), args.facts ?? null).id,
		saved: listDesigns,
		draft: async () => getDraft(String(chat.id)),
		told: async () => told.filter((one) => one.chat === String(chat.id)),
		change: () =>
			changeDraft({ chat: String(chat.id), ...args.change }).then(
				() => null,
				(error: Error) => error.message,
			),
		/** Asks the camera of a printer for `count` pictures at once, and says how big each was. */
		photos: async () => (await Promise.all(Array.from({ length: args.count }, () => photo(args.printer)))).map((frame) => frame.length),
		/** Turns notifications on for a browser, as Settings does, or with `session` alone off for all of its sign-in. */
		subscribe: async () => addDevice(args.subscription, "test-session", "Test browser"),
		signOut: async () => removeDevices({ session: "test-session" }),
		/** The print watcher's open alerts, how many pictures it looked at, and what a person does on an alert. */
		alerts: async () => ({ alerts: openAlerts(), looks }),
		pause: () =>
			pause(args.id).then(
				() => null,
				(error: Error) => error.message,
			),
		dismiss: async () => dismiss(args.id),
		watching: async () => setWatching(args.on),
		/** Designs that still have work to do. */
		working: async () => (await harness.inspect(context)).tasks.filter(({ record }) => record.conversationId !== chat.id).length,
	};
	process.send!({ id, result: await commands[name]!() });
});
process.send!({ ready: true });

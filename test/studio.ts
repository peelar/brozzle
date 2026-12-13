// The studio with a scripted model, driven by messages from its parent process, so that a test can kill it.
import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { checkConnection, context, openStudio } from "../src/agent.ts";
import { Decision, DECISION_KEY, PrintsDoc } from "../src/print-job.ts";

type Messages = readonly { role: string; content: unknown }[];
const AGENT = "gpt-6.1-terra";
const DESIGNER = "gpt-6.3-astra";

const call = (name: string, args: object) => fauxAssistantMessage(fauxToolCall(name, args as never), { stopReason: "toolUse" });

/** "print 7" asks for a print, "design a hook" for a design, and "more: ..." for a design that goes on from the last one. */
function agent(messages: Messages) {
	const last = messages.findLast(({ role }) => role === "user" || role === "toolResult");
	const said = last?.role === "user" ? JSON.stringify(last.content) : "";
	const [, id] = /print (\d+)/.exec(said) ?? [];
	if (id) return call("request_print", { queue_item_id: Number(id) });
	const [, more, task] = /(more: )?(design [\w ]+)/.exec(said) ?? [];
	return task ? call("design", { task, follow_up: more !== undefined }) : fauxAssistantMessage("Done.");
}

/** Uses one tool, then takes its time, and says how many tasks it knows of. */
async function designer(messages: Messages) {
	const tasks = messages.filter(({ role, content }) => role === "user" && /design /.test(JSON.stringify(content)));
	if (messages.at(-1)?.role === "user") return call("list_designs", {});
	await new Promise((resolve) => setTimeout(resolve, 1000));
	return fauxAssistantMessage(`Task ${tasks.length} is done. ${JSON.stringify(tasks.at(-1)?.content)}`);
}

const faux = fauxProvider({ provider: "openai-codex", models: [{ id: AGENT }, { id: DESIGNER }] });
faux.setResponses(
	Array.from({ length: 200 }, () => ({ messages }: { messages: Messages }, _options: unknown, _state: unknown, model: { id: string }) => (model.id === DESIGNER ? designer(messages) : agent(messages))) as never,
);
const models = createModels();
models.setProvider(faux.provider);
const { harness, root } = await openStudio(models);

const read = async () => (await root.entries({}, 200, undefined, context)).items;
const designs = () => root.commit(async (tx) => (await tx.scanConversations({ ownerConversationId: root.id }, 100)).items.map(({ id }) => id), context);

process.on("message", async ({ id, name, args }: { id: number; name: string; args: any }) => {
	const say = (text: string) => root.submit({ type: "input", content: text, entry: { kind: "studio.message", data: { text, files: [] } }, whenBusy: "steer" }, context);
	const commands: Record<string, () => Promise<unknown>> = {
		say: async () => (await (await say(args.text)).wait(context)).status,
		begin: async () => void (await say(args.text)),
		stop: () => root.abort(context),
		idle: () => root.waitForIdle(context),
		topic: () => root.reset(undefined, context),
		prints: async () => (await harness.snapshot(PrintsDoc, root.id, context))?.prints,
		decide: () => harness.signal(args.job, Decision, DECISION_KEY, { allow: args.allow, at: Date.now() }, context),
		events: async () => (await read()).filter(({ kind }) => kind === "studio.event").map(({ data }) => (data as { text: string }).text),
		/** How each design call ended, oldest first. */
		results: async () =>
			(await read()).toReversed().flatMap(({ model }) => {
				const message = model?.[0];
				return message?.role === "toolResult" && message.toolName === "design" ? [{ text: JSON.stringify(message.content), isError: message.isError }] : [];
			}),
		/** Looks at the printer again, and names the tools the agent has then. */
		tools: async () => {
			await checkConnection();
			return (await root.agent(context)).tools.map(({ name }) => name);
		},
		designs,
		/** Designs that still have work to do. */
		working: async () => (await harness.inspect(context)).tasks.filter(({ record }) => record.conversationId !== root.id).length,
	};
	process.send!({ id, result: await commands[name]!() });
});
process.send!({ ready: true });

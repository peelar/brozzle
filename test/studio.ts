// The studio with a scripted model, driven by messages from its parent process, so that a test can kill it.
import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { context, openStudio } from "../src/agent.ts";
import { Decision, DECISION_KEY, PrintsDoc } from "../src/print-job.ts";

const faux = fauxProvider({ provider: "openai-codex", models: [{ id: "gpt-6.1-terra" }, { id: "gpt-6.3-astra" }] });
faux.setResponses(
	Array.from({ length: 200 }, () => ({ messages }: { messages: readonly { role: string; content: unknown }[] }) => {
		const last = messages.findLast(({ role }) => role === "user" || role === "toolResult");
		const [, id] = /print (\d+)/.exec(last?.role === "user" ? JSON.stringify(last.content) : "") ?? [];
		return id ? fauxAssistantMessage(fauxToolCall("request_print", { queue_item_id: Number(id) }), { stopReason: "toolUse" }) : fauxAssistantMessage("Done.");
	}) as never,
);
const models = createModels();
models.setProvider(faux.provider);
const { harness, root } = await openStudio(models);

process.on("message", async ({ id, name, args }: { id: number; name: string; args: any }) => {
	const commands: Record<string, () => Promise<unknown>> = {
		say: async () => (await (await root.submit({ type: "input", content: args.text }, context)).wait(context)).status,
		prints: async () => (await harness.snapshot(PrintsDoc, root.id, context))?.prints,
		decide: () => harness.signal(args.job, Decision, DECISION_KEY, { allow: args.allow, at: Date.now() }, context),
		events: async () => (await root.entries({}, 200, undefined, context)).items.filter(({ kind }) => kind === "studio.event").map(({ data }) => (data as { text: string }).text),
	};
	process.send!({ id, result: await commands[name]!() });
});
process.send!({ ready: true });
